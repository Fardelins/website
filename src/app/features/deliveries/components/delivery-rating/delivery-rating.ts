import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
} from '@angular/core';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { solarStarBold } from '@ng-icons/solar-icons/bold';
import {
  solarCheckCircleBoldDuotone,
  solarDangerCircleBoldDuotone,
  solarPenBoldDuotone,
} from '@ng-icons/solar-icons/bold-duotone';
import { solarStarLinear } from '@ng-icons/solar-icons/linear';
import { HapticsService } from '@core/services/haptics.service';
import { ToastService } from '@core/services/toast.service';
import {
  DeliveryRating,
  DeliveryRatingService,
  ISSUE_TAGS,
  MAX_RATING_PHOTOS,
  PRAISE_TAGS,
  RatingError,
  RatingPhoto,
  RatingTag,
} from '../../delivery-rating.service';
import { ImageUploadService } from '@core/services/image-upload.service';

const VERDICTS = ['Very poor', 'Poor', 'Okay', 'Good', 'Excellent'] as const;
const TAG_LABELS: Record<RatingTag, string> = {
  on_time: 'On time',
  rider_polite: 'Rider was polite',
  well_wrapped: 'Well wrapped',
  communication: 'Communication',
  late_pickup: 'Late pick-up',
  late_delivery: 'Late delivery',
  parcel_damaged: 'Parcel damaged',
  poor_updates: 'Poor updates',
  rude_rider: 'Rude rider',
  overcharged: 'Overcharged',
};
const NOTE_LIMIT = 300;

type Phase = 'loading' | 'failed' | 'rate' | 'done' | 'deleted';

@Component({
  selector: 'app-delivery-rating',
  imports: [NgIcon],
  viewProviders: [
    provideIcons({
      solarStarBold,
      solarStarLinear,
      solarCheckCircleBoldDuotone,
      solarDangerCircleBoldDuotone,
      solarPenBoldDuotone,
    }),
  ],
  templateUrl: './delivery-rating.html',
  styleUrls: ['../../../../shared/styles/forms.css', './delivery-rating.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DeliveryRatingCard {
  private readonly api = inject(DeliveryRatingService);
  private readonly toast = inject(ToastService);
  private readonly haptics = inject(HapticsService);
  private readonly uploads = inject(ImageUploadService);

  readonly trackingId = input.required<string>();
  readonly courierName = input<string | null>(null);
  readonly deliveredLabel = input<string | null>(null);
  readonly rated = output<DeliveryRating>();

  protected readonly stars = [1, 2, 3, 4, 5];
  protected readonly noteLimit = NOTE_LIMIT;
  protected readonly phase = signal<Phase>('loading');
  protected readonly score = signal(0);
  protected readonly preview = signal(0);
  protected readonly tags = signal<readonly RatingTag[]>([]);
  protected readonly note = signal('');
  protected readonly saving = signal(false);
  protected readonly saved = signal<DeliveryRating | null>(null);
  protected readonly photos = signal<readonly RatingPhoto[]>([]);
  protected readonly uploading = signal(false);
  protected readonly photoError = signal<string | null>(null);
  protected readonly confirmingDelete = signal(false);
  protected readonly deleting = signal(false);
  protected readonly maxPhotos = MAX_RATING_PHOTOS;
  protected readonly editing = computed(() => this.saved() !== null);

  protected readonly courier = computed(() => this.courierName() || 'your courier');
  /** Stars light up to the hovered star while pointing, otherwise to the chosen score. */
  protected readonly lit = computed(() => this.preview() || this.score());
  protected readonly verdict = computed(() => (this.lit() ? VERDICTS[this.lit() - 1] : null));
  protected readonly positive = computed(() => this.score() >= 4);
  protected readonly options = computed<readonly RatingTag[]>(() =>
    this.positive() ? PRAISE_TAGS : ISSUE_TAGS,
  );
  protected readonly tagLabels = TAG_LABELS;
  protected readonly editable = computed(() => this.saved()?.editable !== false);
  protected readonly savedVerdict = computed(() => {
    const rating = this.saved();
    return rating ? VERDICTS[rating.score - 1] : '';
  });

  constructor() {
    effect(() => {
      const trackingId = this.trackingId();
      untracked(() => void this.load(trackingId));
    });
  }

  protected async load(trackingId = this.trackingId()): Promise<void> {
    this.phase.set('loading');
    try {
      const rating = await this.api.get(trackingId);
      this.saved.set(rating);
      this.phase.set(!rating ? 'rate' : rating.deleted ? 'deleted' : 'done');
    } catch {
      this.phase.set('failed');
    }
  }

  protected pick(value: number): void {
    // Praise and problems are different lists, so crossing the 3/4 line clears the picks.
    if (value >= 4 !== this.score() >= 4) this.tags.set([]);
    this.score.set(value);
    this.haptics.selection();
  }

  protected toggleTag(tag: RatingTag): void {
    this.tags.update((list) =>
      list.includes(tag) ? list.filter((t) => t !== tag) : [...list, tag],
    );
    this.haptics.selection();
  }

  protected onNote(event: Event): void {
    this.note.set((event.target as HTMLTextAreaElement).value.slice(0, NOTE_LIMIT));
  }

  protected edit(): void {
    const rating = this.saved();
    if (!rating || !this.editable()) return;
    this.score.set(rating.score);
    this.tags.set(rating.tags ?? []);
    this.note.set(rating.comment);
    this.photos.set(rating.images ?? []);
    this.photoError.set(null);
    this.confirmingDelete.set(false);
    this.phase.set('rate');
    this.haptics.light();
  }

  protected cancelEdit(): void {
    this.phase.set('done');
    this.preview.set(0);
  }

  protected async addPhotos(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    input.value = '';
    const room = MAX_RATING_PHOTOS - this.photos().length;
    if (!files.length || room <= 0 || this.uploading()) return;
    this.photoError.set(files.length > room ? `Only ${MAX_RATING_PHOTOS} photos fit.` : null);
    this.uploading.set(true);
    try {
      const added = await this.uploads.upload(files.slice(0, room));
      this.photos.update((list) => [...list, ...added].slice(0, MAX_RATING_PHOTOS));
    } catch (error) {
      this.photoError.set((error as Error).message);
      this.haptics.error();
    } finally {
      this.uploading.set(false);
    }
  }

  protected removePhoto(id: string): void {
    this.photos.update((list) => list.filter((photo) => photo.id !== id));
    this.photoError.set(null);
  }

  protected async remove(): Promise<void> {
    if (this.deleting()) return;
    this.deleting.set(true);
    try {
      await this.api.remove(this.trackingId());
      this.saved.set(null);
      this.phase.set('deleted');
      this.toast.success('Review deleted');
    } catch (error) {
      this.toast.error("Couldn't delete your review", { description: (error as Error).message });
      this.haptics.error();
    } finally {
      this.deleting.set(false);
      this.confirmingDelete.set(false);
    }
  }

  protected async submit(): Promise<void> {
    if (!this.score() || this.saving() || this.uploading()) return;
    this.saving.set(true);
    this.haptics.light();
    try {
      // An empty list only matters on an edit, where it removes the old photos.
      const photos = this.photos().length || this.saved()?.images?.length;
      const rating = await this.api.save(
        this.trackingId(),
        {
          score: this.score(),
          comment: this.note().trim(),
          tags: [...this.tags()],
          ...(photos ? { images: [...this.photos()] } : {}),
        },
        this.editing(),
      );
      const updated = this.editing();
      this.saved.set(rating);
      this.phase.set('done');
      this.rated.emit(rating);
      this.toast.success(updated ? 'Rating updated' : 'Thanks for rating', {
        description: `You gave ${this.courier()} ${rating.score} out of 5.`,
      });
      this.haptics.success();
    } catch (error) {
      this.toast.error("Couldn't send your rating", {
        description: (error as Error).message,
        actions:
          error instanceof RatingError && error.final
            ? undefined
            : [{ label: 'Try again', run: () => void this.submit() }],
      });
      this.haptics.error();
    } finally {
      this.saving.set(false);
    }
  }

  protected starLabel(value: number): string {
    return `${value} out of 5, ${VERDICTS[value - 1]}`;
  }
}
