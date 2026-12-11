import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { AuthService } from '@core/auth/auth.service';
import { ToastService } from '@core/services/toast.service';
import { DeliveriesService } from '@features/deliveries/deliveries.service';
import { parcelStatusGroup } from '@shared/parcel-status';
import { ProfileService } from '../../profile.service';

type Step = 'idle' | 'checking' | 'blocked' | 'confirm' | 'deleting';

@Component({
  selector: 'app-delete-account',
  templateUrl: './delete-account.html',
  styleUrls: ['../../../../shared/styles/forms.css', './delete-account.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DeleteAccount {
  private readonly auth = inject(AuthService);
  private readonly profile = inject(ProfileService);
  private readonly deliveries = inject(DeliveriesService);
  private readonly router = inject(Router);
  private readonly toast = inject(ToastService);

  protected readonly step = signal<Step>('idle');
  protected readonly typed = signal('');
  protected readonly error = signal<string | null>(null);
  protected readonly parcelId = signal('');
  protected readonly email = computed(() => this.auth.user()?.email ?? '');
  protected readonly matches = computed(
    () => !!this.email() && this.typed().trim().toLowerCase() === this.email().toLowerCase(),
  );

  protected async start(): Promise<void> {
    this.step.set('checking');
    this.error.set(null);
    this.typed.set('');
    try {
      // The API doesn't say it refuses this, so the web checks for a parcel on the way first.
      const active = (await this.deliveries.list(true)).find((parcel) => {
        const group = parcelStatusGroup(parcel.status);
        return group !== 'delivered' && group !== 'cancelled';
      });
      this.parcelId.set(active?.trackingId ?? '');
      this.step.set(active ? 'blocked' : 'confirm');
    } catch {
      this.error.set("We couldn't check your parcels. Please try again.");
      this.step.set('idle');
    }
  }

  protected cancel(): void {
    this.step.set('idle');
    this.error.set(null);
  }

  protected async remove(event: Event): Promise<void> {
    event.preventDefault();
    if (!this.matches() || this.step() === 'deleting') return;
    this.step.set('deleting');
    this.error.set(null);
    try {
      await this.profile.deleteAccount();
    } catch (error) {
      this.error.set((error as Error).message);
      this.step.set('confirm');
      return;
    }
    await this.auth.logout();
    this.toast.success('Your account was deleted');
    await this.router.navigate(['/']);
  }
}
