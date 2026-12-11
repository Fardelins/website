import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  afterNextRender,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { formatDate } from '@features/deliveries/deliveries.model';
import { CourierRate } from '../../send-delivery.model';
import { CourierReview, CourierReviewsService, ReviewFilter } from './courier-reviews.service';

const TAGS: Record<string, string> = {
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

@Component({
  selector: 'app-courier-reviews',
  templateUrl: './courier-reviews.html',
  styleUrls: ['../../../../shared/styles/forms.css', './courier-reviews.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class CourierReviews {
  private readonly api = inject(CourierReviewsService);
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');

  readonly courierId = input.required<string>();
  readonly courierName = input.required<string>();
  readonly rate = input<CourierRate | null>(null);
  readonly closed = output<void>();

  protected readonly stars = [5, 4, 3, 2, 1];
  protected readonly tagLabels = TAGS;
  protected readonly formatDate = formatDate;
  protected readonly filter = signal<ReviewFilter>({ rating: null, withPhotos: false });
  protected readonly reviews = signal<CourierReview[]>([]);
  protected readonly average = signal<number | null>(null);
  protected readonly count = signal(0);
  protected readonly hasMore = signal(false);
  protected readonly loading = signal(true);
  protected readonly error = signal<string | null>(null);

  private page = 1;
  private request = 0;

  constructor() {
    afterNextRender(() => {
      this.dialog().nativeElement.showModal?.();
      void this.load(1);
    });
  }

  protected setFilter(patch: Partial<ReviewFilter>): void {
    this.filter.update((filter) => ({ ...filter, ...patch }));
    this.reviews.set([]);
    void this.load(1);
  }

  protected more(): void {
    void this.load(this.page + 1);
  }

  protected retry(): void {
    void this.load(this.reviews().length ? this.page + 1 : 1);
  }

  protected onBackdrop(event: MouseEvent): void {
    if (event.target === this.dialog().nativeElement) this.closed.emit();
  }

  private async load(page: number): Promise<void> {
    const request = ++this.request;
    this.loading.set(true);
    this.error.set(null);
    try {
      const result = await this.api.list(this.courierId(), this.filter(), page);
      if (request !== this.request) return;
      this.page = page;
      this.reviews.update((list) => (page === 1 ? result.reviews : [...list, ...result.reviews]));
      this.average.set(result.average);
      this.count.set(result.count);
      this.hasMore.set(result.hasMore);
    } catch (error) {
      if (request === this.request) this.error.set((error as Error).message);
    } finally {
      if (request === this.request) this.loading.set(false);
    }
  }
}
