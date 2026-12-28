import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Injectable, PLATFORM_ID, computed, inject, signal } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { firstValueFrom } from 'rxjs';
import { AuthService } from '@core/auth/auth.service';
import { injectLogisticsApiUrl } from './logistics-api.config';

export interface SavedAddress {
  id: string;
  label: string;
  address: string;
  state: string;
  city: string;
  primary?: boolean;
  gateCode?: string;
  directions?: string;
}

export interface SavedAddressInput extends Omit<SavedAddress, 'id' | 'primary'> {
  stateId?: number;
  cityId?: number;
}

export type AddressResult = { ok: true; address?: SavedAddress } | { ok: false; message: string };

export const MAX_SAVED_ADDRESSES = 5;

const STORAGE_PREFIX = 'fardelins.saved-addresses';
const FALLBACK_ERROR = 'We could not save that address. Try again.';

interface ApiAddress {
  id: string;
  label: string;
  apartment_gate_code?: string | null;
  courier_directions?: string | null;
  is_default?: boolean;
  location?: {
    address?: string;
    city?: { name?: string } | null;
    state?: { name?: string } | null;
  } | null;
}

@Injectable({ providedIn: 'root' })
export class SavedAddressesService {
  private readonly isBrowser = isPlatformBrowser(inject(PLATFORM_ID));
  private readonly http = inject(HttpClient);
  private readonly apiUrl = injectLogisticsApiUrl();
  private readonly auth = inject(AuthService);
  private readonly ownerId = signal<string | null>(null);
  private readonly addresses = signal<SavedAddress[]>([]);

  readonly items = this.addresses.asReadonly();
  readonly count = computed(() => this.addresses().length);

  load(ownerId: string): void {
    if (this.ownerId() === ownerId) return;
    this.ownerId.set(ownerId);
    this.addresses.set([]);
    if (this.isMock()) {
      this.loadLocal(ownerId);
      return;
    }
    void this.refresh(ownerId);
  }

  async add(input: SavedAddressInput): Promise<AddressResult> {
    if (this.addresses().length >= MAX_SAVED_ADDRESSES) {
      return { ok: false, message: `You can save up to ${MAX_SAVED_ADDRESSES} addresses.` };
    }
    if (this.isMock()) {
      const saved = { ...stripIds(input), id: crypto.randomUUID() };
      this.addresses.update((items) => [...items, saved]);
      this.persistLocal();
      return { ok: true, address: saved };
    }
    return this.send(() =>
      this.http.post<{ data: ApiAddress }>(this.apiUrl('/user/addresses'), createBody(input)),
    );
  }

  async update(id: string, input: SavedAddressInput): Promise<AddressResult> {
    if (this.isMock()) {
      this.addresses.update((items) =>
        items.map((item) =>
          item.id === id ? { ...stripIds(input), id, primary: item.primary } : item,
        ),
      );
      this.persistLocal();
      return { ok: true };
    }
    return this.send(() =>
      this.http.patch<{ data: ApiAddress }>(
        this.apiUrl(`/user/addresses/${id}`),
        createBody(input, true),
      ),
    );
  }

  /** The server has no "unset": choosing the current primary does nothing. */
  async setPrimary(id: string): Promise<AddressResult> {
    if (this.addresses().find((item) => item.id === id)?.primary) return { ok: true };
    if (this.isMock()) {
      this.addresses.update((items) => items.map((item) => ({ ...item, primary: item.id === id })));
      this.persistLocal();
      return { ok: true };
    }
    return this.send(() =>
      this.http.patch<{ data: ApiAddress }>(this.apiUrl(`/user/addresses/${id}/default`), {}),
    );
  }

  async remove(id: string): Promise<AddressResult> {
    if (this.isMock()) {
      this.addresses.update((items) => items.filter((item) => item.id !== id));
      this.persistLocal();
      return { ok: true };
    }
    return this.send(() => this.http.delete(this.apiUrl(`/user/addresses/${id}`)));
  }

  /** Undo after a delete: the server has dropped the old id, so this saves it again as new. */
  restore(address: SavedAddress): Promise<AddressResult> {
    const { id: _id, primary: _primary, ...rest } = address;
    return this.add(rest);
  }

  private async send(request: () => ReturnType<HttpClient['get']>): Promise<AddressResult> {
    try {
      await firstValueFrom(request());
    } catch (error) {
      return { ok: false, message: errorMessage(error) };
    }
    await this.refresh(this.ownerId());
    return { ok: true };
  }

  private async refresh(ownerId: string | null): Promise<void> {
    try {
      const body = await firstValueFrom(
        this.http.get<{ data?: ApiAddress[] }>(this.apiUrl('/user/addresses')),
      );
      if (this.ownerId() !== ownerId) return;
      this.addresses.set((body.data ?? []).map(fromApi));
    } catch {
      // Keep what is on screen; the next load or change tries again.
    }
  }

  private isMock(): boolean {
    return this.auth.isMockSession();
  }

  private loadLocal(ownerId: string): void {
    if (!this.isBrowser) return;
    try {
      const raw = localStorage.getItem(`${STORAGE_PREFIX}.${ownerId}`);
      const parsed = raw ? (JSON.parse(raw) as unknown) : [];
      this.addresses.set(Array.isArray(parsed) ? parsed.filter(isSavedAddress) : []);
    } catch {
      this.addresses.set([]);
    }
  }

  private persistLocal(): void {
    const ownerId = this.ownerId();
    if (!this.isBrowser || !ownerId) return;
    localStorage.setItem(`${STORAGE_PREFIX}.${ownerId}`, JSON.stringify(this.addresses()));
  }
}

function fromApi(item: ApiAddress): SavedAddress {
  return {
    id: item.id,
    label: item.label,
    address: item.location?.address ?? '',
    state: item.location?.state?.name ?? '',
    city: item.location?.city?.name ?? '',
    primary: item.is_default === true,
    gateCode: item.apartment_gate_code ?? undefined,
    directions: item.courier_directions ?? undefined,
  };
}

/** Omits empty optional fields: the server rejects null on PATCH, and ids it can geocode itself. */
function createBody(input: SavedAddressInput, editing = false): Record<string, unknown> {
  const body: Record<string, unknown> = {
    label: input.label.trim(),
    location: {
      address: input.address.trim(),
      ...(input.stateId ? { state_id: input.stateId } : {}),
      ...(input.cityId ? { city_id: input.cityId } : {}),
    },
    is_enabled: true,
  };
  // Only the gate code can be cleared (null); the server rejects null directions on PATCH.
  if (input.gateCode?.trim()) body['apartment_gate_code'] = input.gateCode.trim();
  else if (editing) body['apartment_gate_code'] = null;
  if (input.directions?.trim()) body['courier_directions'] = input.directions.trim();
  return body;
}

function stripIds(input: SavedAddressInput): Omit<SavedAddress, 'id'> {
  const { stateId: _s, cityId: _c, ...rest } = input;
  return rest;
}

function errorMessage(error: unknown): string {
  if (!(error instanceof HttpErrorResponse)) return FALLBACK_ERROR;
  if (error.status === 409) return 'You already have an address with that label.';
  if (error.status !== 400) return FALLBACK_ERROR;
  const message = (error.error as { message?: string | string[] } | null)?.message;
  return (Array.isArray(message) ? message[0] : message) || FALLBACK_ERROR;
}

function isSavedAddress(value: unknown): value is SavedAddress {
  if (!value || typeof value !== 'object') return false;
  const address = value as Partial<SavedAddress>;
  return Boolean(address.id && address.label && address.address && address.state);
}
