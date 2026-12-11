import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthService } from '@core/auth/auth.service';
import { ToastService } from '@core/services/toast.service';
import { DeliveriesService } from '@features/deliveries/deliveries.service';
import { ProfileService } from '../../profile.service';
import { DeleteAccount } from './delete-account';

describe('DeleteAccount', () => {
  let fixture: ComponentFixture<DeleteAccount>;
  const auth = { user: () => ({ email: 'sam@example.com' }), logout: vi.fn() };
  const profile = { deleteAccount: vi.fn() };
  const deliveries = { list: vi.fn() };
  const router = { navigate: vi.fn() };
  const root = () => fixture.nativeElement as HTMLElement;

  async function tapDelete() {
    (root().querySelector('.danger__start') as HTMLButtonElement).click();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  beforeEach(async () => {
    vi.clearAllMocks();
    TestBed.resetTestingModule();
    await TestBed.configureTestingModule({
      imports: [DeleteAccount],
      providers: [
        { provide: AuthService, useValue: auth },
        { provide: ProfileService, useValue: profile },
        { provide: DeliveriesService, useValue: deliveries },
        { provide: Router, useValue: router },
        { provide: ToastService, useValue: { success: vi.fn() } },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(DeleteAccount);
    fixture.detectChanges();
  });

  it('refuses while a parcel is still open', async () => {
    deliveries.list.mockResolvedValue([{ trackingId: 'FDL-1', status: 'in_transit' }]);
    await tapDelete();
    expect(root().textContent).toContain('You have a parcel still open (FDL-1)');
    expect(root().querySelector('form')).toBeNull();
  });

  it('deletes only after the email is typed, then signs out', async () => {
    deliveries.list.mockResolvedValue([{ trackingId: 'FDL-2', status: 'completed' }]);
    await tapDelete();
    const submit = root().querySelector('button[type=submit]') as HTMLButtonElement;
    expect(submit.disabled).toBe(true);

    const input = root().querySelector('input') as HTMLInputElement;
    input.value = 'sam@example.com';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    submit.click();
    await fixture.whenStable();

    expect(profile.deleteAccount).toHaveBeenCalled();
    expect(auth.logout).toHaveBeenCalled();
    expect(router.navigate).toHaveBeenCalledWith(['/']);
  });
});
