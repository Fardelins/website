import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { AuthService } from '@core/auth/auth.service';
import { MAX_SAVED_ADDRESSES, SavedAddressesService } from './saved-addresses.service';

const apiAddress = (id: string, label: string, isDefault = false) => ({
  id,
  label,
  is_default: isDefault,
  apartment_gate_code: null,
  courier_directions: null,
  location: {
    address: '12 Admiralty Way',
    city: { id: 1, name: 'lekki' },
    state: { id: 2, name: 'lagos' },
  },
});

describe('SavedAddressesService', () => {
  const mock = signal(false);
  let http: HttpTestingController;

  beforeEach(() => {
    localStorage.clear();
    mock.set(false);
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: AuthService, useValue: { isMockSession: mock } },
      ],
    });
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('loads addresses from the API and maps the default to primary', async () => {
    const service = TestBed.inject(SavedAddressesService);
    service.load('customer-a');
    http
      .expectOne('/v1/user/addresses')
      .flush({ data: [apiAddress('a1', 'home', true), apiAddress('a2', 'work')] });
    await Promise.resolve();

    expect(service.items()).toEqual([
      expect.objectContaining({
        id: 'a1',
        label: 'home',
        state: 'lagos',
        city: 'lekki',
        primary: true,
      }),
      expect.objectContaining({ id: 'a2', primary: false }),
    ]);
  });

  it('posts a new address without empty optional fields, then reloads', async () => {
    const service = TestBed.inject(SavedAddressesService);
    service.load('customer-a');
    http.expectOne('/v1/user/addresses').flush({ data: [] });

    const pending = service.add({
      label: ' Office ',
      address: '4 Marina Road',
      state: 'Lagos',
      city: 'Lagos Island',
      stateId: 2,
    });
    const post = http.expectOne((req) => req.method === 'POST');
    expect(post.request.body).toEqual({
      label: 'Office',
      location: { address: '4 Marina Road', state_id: 2 },
      is_enabled: true,
    });
    post.flush({ data: apiAddress('a3', 'office') });
    await Promise.resolve();
    http
      .expectOne((req) => req.method === 'GET')
      .flush({ data: [apiAddress('a3', 'office', true)] });

    expect((await pending).ok).toBe(true);
  });

  it('sends gate code and directions, and clears only the gate code on edit', async () => {
    const service = TestBed.inject(SavedAddressesService);
    service.load('customer-a');
    http.expectOne('/v1/user/addresses').flush({ data: [] });

    const create = service.add({
      label: 'home',
      address: '12 Admiralty Way',
      state: 'Lagos',
      city: '',
      gateCode: 'Gate 4',
      directions: 'Call me',
    });
    const post = http.expectOne((req) => req.method === 'POST');
    expect(post.request.body).toEqual(
      expect.objectContaining({ apartment_gate_code: 'Gate 4', courier_directions: 'Call me' }),
    );
    post.flush({ data: apiAddress('a1', 'home') });
    await Promise.resolve();
    http.expectOne((req) => req.method === 'GET').flush({ data: [apiAddress('a1', 'home', true)] });
    await create;

    const edit = service.update('a1', {
      label: 'home',
      address: '12 Admiralty Way',
      state: 'Lagos',
      city: '',
      gateCode: '',
      directions: '',
    });
    const patch = http.expectOne((req) => req.method === 'PATCH');
    expect(patch.request.body['apartment_gate_code']).toBeNull();
    expect(patch.request.body).not.toHaveProperty('courier_directions');
    patch.flush({ data: apiAddress('a1', 'home') });
    await Promise.resolve();
    http.expectOne((req) => req.method === 'GET').flush({ data: [] });
    await edit;
  });

  it('turns a duplicate label (409) into a friendly message', async () => {
    const service = TestBed.inject(SavedAddressesService);
    service.load('customer-a');
    http.expectOne('/v1/user/addresses').flush({ data: [] });

    const pending = service.add({
      label: 'home',
      address: '12 Admiralty Way',
      state: 'Lagos',
      city: '',
    });
    http
      .expectOne((req) => req.method === 'POST')
      .flush({ message: 'dup' }, { status: 409, statusText: 'Conflict' });

    expect(await pending).toEqual({
      ok: false,
      message: 'You already have an address with that label.',
    });
  });

  it('refuses a sixth address without calling the API', async () => {
    const service = TestBed.inject(SavedAddressesService);
    service.load('customer-a');
    http.expectOne('/v1/user/addresses').flush({
      data: Array.from({ length: MAX_SAVED_ADDRESSES }, (_, i) => apiAddress(`a${i}`, `l${i}`)),
    });
    await Promise.resolve();

    const result = await service.add({
      label: 'extra',
      address: '1 Long Street',
      state: 'Lagos',
      city: '',
    });
    expect(result.ok).toBe(false);
  });

  it('keeps a browser-only address book for the dev mock account', async () => {
    mock.set(true);
    const service = TestBed.inject(SavedAddressesService);
    service.load('mock');
    const result = await service.add({
      label: 'Home',
      address: '12 Admiralty Way',
      state: 'Lagos',
      city: 'Lekki',
    });
    expect(result.ok).toBe(true);
    await service.setPrimary(service.items()[0].id);
    expect(service.items()[0].primary).toBe(true);
    await service.remove(service.items()[0].id);
    expect(service.items()).toEqual([]);
  });
});
