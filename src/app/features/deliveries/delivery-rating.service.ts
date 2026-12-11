import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { parseApiError } from '@core/auth/auth.models';
import { AuthService } from '@core/auth/auth.service';
import { injectLogisticsApiUrl } from '@core/services/logistics-api.config';

/** The API's tag names. Praise goes with 4 or 5 stars, problems with 3 or fewer. */
export const PRAISE_TAGS = ['on_time', 'rider_polite', 'well_wrapped', 'communication'] as const;
export const ISSUE_TAGS = [
  'late_pickup',
  'late_delivery',
  'parcel_damaged',
  'poor_updates',
  'rude_rider',
  'overcharged',
] as const;
export type RatingTag = (typeof PRAISE_TAGS)[number] | (typeof ISSUE_TAGS)[number];

export interface DeliveryRating {
  score: number;
  comment: string;
  tags?: RatingTag[];
  /** False once the edit window has closed; absent means the API didn't say. */
  editable?: boolean;
  /** Left undefined when saving, the API keeps whatever photos it already has. */
  images?: RatingPhoto[];
  deleted?: boolean;
}

export interface RatingPhoto {
  id: string;
  link: string;
}

export const MAX_RATING_PHOTOS = 4;

/** `final` means sending again cannot work, so no retry should be offered. */
export class RatingError extends Error {
  constructor(
    message: string,
    readonly final = false,
  ) {
    super(message);
  }
}

const SAVE_ERRORS: Record<string, { message: string; final: boolean }> = {
  REVIEW_ALREADY_EXISTS: {
    message: 'This delivery has already been reviewed. Each one can only be reviewed once.',
    final: true,
  },
  REVIEW_NOT_ALLOWED: {
    message: 'You can review this delivery once it has been delivered.',
    final: true,
  },
  REVIEW_TAG_INVALID: { message: 'One of those picks was not accepted.', final: false },
  REVIEW_COMMENT_TOO_LONG: { message: 'Your comment is too long.', final: false },
  REVIEW_PHOTO_LIMIT: { message: `Add up to ${MAX_RATING_PHOTOS} photos.`, final: false },
};

@Injectable({ providedIn: 'root' })
export class DeliveryRatingService {
  private readonly http = inject(HttpClient);
  private readonly apiUrl = injectLogisticsApiUrl();
  private readonly auth = inject(AuthService);
  private readonly mockRatings = new Map<string, DeliveryRating>();

  /** The customer's rating for a parcel, or null when it hasn't been rated (the API answers 404). */
  async get(trackingId: string): Promise<DeliveryRating | null> {
    if (this.auth.isMockSession()) return this.mockRatings.get(trackingId) ?? null;
    try {
      return readRating(await firstValueFrom(this.http.get(this.url(trackingId))));
    } catch (error) {
      if (error instanceof HttpErrorResponse && error.status === 404) return null;
      throw new Error(parseApiError(error, "We couldn't load your rating."));
    }
  }

  async save(trackingId: string, rating: DeliveryRating, update: boolean): Promise<DeliveryRating> {
    if (this.auth.isMockSession()) {
      this.mockRatings.set(trackingId, rating);
      return rating;
    }
    // The tracking code in the path identifies the shipment; BE rejects the UUID and wants no `id` in the body.
    const body = {
      score: rating.score,
      comment: rating.comment,
      tags: rating.tags ?? [],
      ...(rating.images ? { images: rating.images.map((image) => image.id) } : {}),
      // Sent on create only, so an update can't turn an anonymous review public.
      ...(update ? {} : { anonymous: false }),
    };
    try {
      await firstValueFrom(
        update
          ? this.http.patch(this.url(trackingId), body)
          : this.http.post(this.url(trackingId), body),
      );
      return rating;
    } catch (error) {
      const code = (error as HttpErrorResponse).error?.code;
      const known = typeof code === 'string' ? SAVE_ERRORS[code] : undefined;
      if (known) throw new RatingError(known.message, known.final);
      throw new RatingError(
        parseApiError(error, "We couldn't send your rating. Please try again."),
      );
    }
  }

  async remove(trackingId: string): Promise<void> {
    if (this.auth.isMockSession()) {
      this.mockRatings.set(trackingId, { score: 0, comment: '', deleted: true });
      return;
    }
    try {
      await firstValueFrom(this.http.delete(this.url(trackingId)));
    } catch (error) {
      throw new RatingError(parseApiError(error, "We couldn't delete your review."));
    }
  }

  private url(trackingId: string): string {
    return this.apiUrl(`/shipment-rating/${encodeURIComponent(trackingId)}`);
  }
}

// The GET route has no response schema in the spec, so read the obvious shapes and ignore anything without a score.
function readRating(body: unknown): DeliveryRating | null {
  const data = (body as { data?: unknown } | null)?.data ?? body;
  const record = Array.isArray(data) ? data[0] : data;
  if (!record || typeof record !== 'object') return null;
  if ((record as Record<string, unknown>)['deleted_at']) {
    return { score: 0, comment: '', deleted: true };
  }
  const score = Number((record as Record<string, unknown>)['score']);
  if (!Number.isFinite(score) || score < 1) return null;
  const { comment, tags, editable, images } = record as Record<string, unknown>;
  const photos = Array.isArray(images)
    ? (images as Partial<RatingPhoto>[]).filter((image) => image?.id && image.link)
    : [];
  const known: readonly unknown[] = [...PRAISE_TAGS, ...ISSUE_TAGS];
  return {
    score: Math.min(Math.round(score), 5),
    comment: typeof comment === 'string' ? comment : '',
    tags: Array.isArray(tags) ? (tags.filter((tag) => known.includes(tag)) as RatingTag[]) : [],
    ...(typeof editable === 'boolean' ? { editable } : {}),
    ...(photos.length ? { images: photos as RatingPhoto[] } : {}),
  };
}
