import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { parseApiError } from '@core/auth/auth.models';
import { AuthService } from '@core/auth/auth.service';
import { injectLogisticsApiUrl } from '@core/services/logistics-api.config';

export interface CourierReview {
  reviewer: string;
  score: number;
  comment: string | null;
  tags: string[];
  images: { id: string; link: string }[];
  created_at: string;
}

export interface CourierReviewPage {
  reviews: CourierReview[];
  average: number | null;
  count: number;
  hasMore: boolean;
}

export interface ReviewFilter {
  /** Stars to show, or null for every rating. */
  rating: number | null;
  withPhotos: boolean;
}

const PAGE_SIZE = 10;

const SAMPLE: CourierReview[] = [
  {
    reviewer: 'Ada O.',
    score: 5,
    comment: 'Sample review: arrived early and well wrapped.',
    tags: ['on_time', 'well_wrapped'],
    images: [],
    created_at: '2026-09-02T10:00:00.000Z',
  },
  {
    reviewer: 'Anonymous',
    score: 3,
    comment: 'Sample review: a little late.',
    tags: ['late_delivery'],
    images: [],
    created_at: '2026-08-20T10:00:00.000Z',
  },
];

@Injectable({ providedIn: 'root' })
export class CourierReviewsService {
  private readonly http = inject(HttpClient);
  private readonly apiUrl = injectLogisticsApiUrl();
  private readonly auth = inject(AuthService);

  async list(courierId: string, filter: ReviewFilter, page: number): Promise<CourierReviewPage> {
    if (this.auth.isMockSession()) {
      const reviews = SAMPLE.filter(
        (review) =>
          (filter.rating === null || review.score === filter.rating) &&
          (!filter.withPhotos || review.images.length > 0),
      );
      return { reviews, average: 4, count: SAMPLE.length, hasMore: false };
    }
    try {
      const body = await firstValueFrom(
        this.http.get<{
          data?: CourierReview[];
          has_next_page?: boolean;
          summary?: { average?: number; count?: number };
        }>(this.apiUrl(`/user/couriers/${encodeURIComponent(courierId)}/reviews`), {
          params: {
            page,
            limit: PAGE_SIZE,
            ...(filter.rating === null ? {} : { rating: filter.rating }),
            ...(filter.withPhotos ? { with_photos: true } : {}),
          },
        }),
      );
      return {
        reviews: (body.data ?? []).map((review) => ({
          ...review,
          tags: review.tags ?? [],
          images: review.images ?? [],
        })),
        average: body.summary?.average ?? null,
        count: body.summary?.count ?? 0,
        hasMore: body.has_next_page === true,
      };
    } catch (error) {
      throw new Error(parseApiError(error, "We couldn't load the reviews."));
    }
  }
}
