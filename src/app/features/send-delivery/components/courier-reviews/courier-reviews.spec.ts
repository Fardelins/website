import { ComponentFixture, TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CourierReviews } from './courier-reviews';
import { CourierReviewsService } from './courier-reviews.service';

describe('CourierReviews', () => {
  let fixture: ComponentFixture<CourierReviews>;
  const api = { list: vi.fn() };
  const root = () => fixture.nativeElement as HTMLElement;

  async function settle() {
    await fixture.whenStable();
    fixture.detectChanges();
  }

  beforeEach(async () => {
    vi.clearAllMocks();
    TestBed.resetTestingModule();
    api.list.mockResolvedValue({
      reviews: [
        {
          reviewer: 'Ada O.',
          score: 5,
          comment: 'Quick',
          tags: ['on_time'],
          images: [],
          created_at: '2026-09-02T10:00:00.000Z',
        },
      ],
      average: 4.5,
      count: 2,
      hasMore: false,
    });
    await TestBed.configureTestingModule({
      imports: [CourierReviews],
      providers: [{ provide: CourierReviewsService, useValue: api }],
    }).compileComponents();
    fixture = TestBed.createComponent(CourierReviews);
    fixture.componentRef.setInput('courierId', 'c1');
    fixture.componentRef.setInput('courierName', 'Swift');
    fixture.detectChanges();
    await settle();
  });

  it('lists reviews with the average and readable tags', () => {
    expect(root().textContent).toContain('4.5 out of 5, 2 reviews');
    expect(root().textContent).toContain('Ada O.');
    expect(root().textContent).toContain('On time');
  });

  it('asks again from the first page when the filter changes', async () => {
    const five = Array.from(root().querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === '5 star',
    )!;
    five.click();
    await settle();
    expect(api.list).toHaveBeenLastCalledWith('c1', { rating: 5, withPhotos: false }, 1);
  });
});
