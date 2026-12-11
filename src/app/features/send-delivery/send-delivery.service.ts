import { HttpClient } from '@angular/common/http';
import { Injectable, inject, isDevMode } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { AuthService } from '@core/auth/auth.service';
import { injectLogisticsApiUrl } from '@core/services/logistics-api.config';
import { parseApiError } from '@core/auth/auth.models';
import { MOCK_COURIERS } from '../../dev/mock-couriers';
import {
  asBag,
  formatMoney,
  readList,
  readRecord,
  readString,
} from '@features/deliveries/deliveries.model';
import {
  CourierRate,
  DeliveryOptions,
  LocationIds,
  Option,
  OrderResult,
  ParcelImage,
  SendDraft,
  handlingNote,
  toBeParcelType,
  toNote,
  normalizePhone,
  toInternationalPhone,
} from './send-delivery.model';
import { ImageUploadService } from '@core/services/image-upload.service';

@Injectable({ providedIn: 'root' })
export class SendDeliveryService {
  private readonly http = inject(HttpClient);
  private readonly auth = inject(AuthService);
  private readonly apiUrl = injectLogisticsApiUrl();
  private readonly imageUpload = inject(ImageUploadService);

  sizes(): Promise<Option[]> {
    return this.options('/shipment-sizes', true);
  }

  async countries(): Promise<Option[]> {
    return this.options('/locality/countries');
  }

  /** States belong to a country by locality id, not name: resolve Nigeria's id first. */
  async states(countryName = 'Nigeria'): Promise<Option[]> {
    const countries = await this.countries();
    const country = countries.find((c) => c.label.toLowerCase() === countryName.toLowerCase());
    if (!country) return [];
    return this.sortedByLabel(this.options(`/locality?parent_id=${country.id}&is_state=true`));
  }

  cities(stateId: number): Promise<Option[]> {
    return this.sortedByLabel(this.options(`/locality?parent_id=${stateId}&is_city=true`));
  }

  private async sortedByLabel(options: Promise<Option[]>): Promise<Option[]> {
    return (await options).sort((a, b) => a.label.localeCompare(b.label));
  }

  /** Name only: orders still need the typed address, which is what couriers are priced on. */
  async findRecipient(username: string): Promise<{ fullName: string } | null> {
    if (this.auth.isMockSession()) return { fullName: 'Aisha Badmus' };
    try {
      const body = await firstValueFrom(
        this.http.get(this.apiUrl('/shipment/recipients/search'), { params: { username } }),
      );
      const found = readList(body)[0] ?? asBag(asBag(body)['data'] ?? body);
      const record = asBag(found);
      if (!readString(record, ['username'])) return null;
      const fullName = [readString(record, ['first_name']), readString(record, ['last_name'])]
        .filter(Boolean)
        .join(' ');
      return { fullName };
    } catch (error) {
      if ((error as { status?: number }).status === 404) return null;
      throw new Error(parseApiError(error, "We couldn't look up that username."));
    }
  }

  async rates(draft: SendDraft): Promise<CourierRate[]> {
    if (this.auth.isMockSession()) {
      const count = Math.max(1, draft.parcel.quantity);
      return MOCK_COURIERS.map((courier) => ({
        rateId: courier.rateId,
        courierName: courier.name,
        courierId: courier.rateId,
        logoUrl: courier.logoUrl,
        amount: courier.amount * count,
        priceLabel:
          formatMoney(courier.amount * count, 'NGN') ??
          `₦${(courier.amount * count).toLocaleString()}`,
        quantityNote: count > 1 ? `${formatMoney(courier.amount, 'NGN')} × ${count}` : null,
        deliveryWindow: courier.deliveryWindow,
        rating: courier.rating,
        reviewCount: courier.reviewCount,
        deliveriesMade: courier.deliveriesMade,
      }));
    }

    const body = await firstValueFrom(
      this.http.post(this.apiUrl('/public/get-shipment-rates'), {
        shipment_size_id: draft.parcel.sizeId,
        origin_locality: {
          country: draft.pickup.country,
          state: draft.pickup.state,
          city: draft.pickup.city || undefined,
        },
        dest_locality: {
          country: draft.dropoff.country,
          state: draft.dropoff.state,
          city: draft.dropoff.city || undefined,
        },
      }),
    );
    return readList(body)
      .map((item) => this.toRate(item, draft.parcel.sizeId, draft, draft.parcel.quantity))
      .filter((rate): rate is CourierRate => rate !== null);
  }

  /**
   * Order creation doesn't return an id, it returns Paystack's payment init: an
   * `authorization_url` to redirect to, plus a `reference` to reconcile later. There is
   * deliberately no id here for the caller to route to a "your delivery is booked" screen with.
   */
  async order(
    draft: SendDraft,
    locations: Record<'pickup' | 'dropoff', LocationIds>,
  ): Promise<OrderResult> {
    if (this.auth.isMockSession()) {
      return {
        reference: `FD-DEMO-${Date.now().toString().slice(-8)}`,
        authorizationUrl: null,
      };
    }

    try {
      const body = await firstValueFrom(
        this.http.post(this.apiUrl(`/customer-shipment/order/${draft.rateId}`), {
          // Optional in the spec, but the only place the typed pickup address travels: omitting it
          // makes BE use the account's stored address instead. All six fields are required when sent.
          sender_details: {
            sender_fullname: draft.pickup.fullName.trim(),
            sender_phone:
              normalizePhone(draft.pickup.phone) ?? toInternationalPhone(draft.pickup.phone),
            sender_email: draft.pickup.email.trim() || undefined,
            sender_address: draft.pickup.address.trim(),
            sender_state_id: locations.pickup.stateId ?? undefined,
            sender_city_id: locations.pickup.cityId ?? undefined,
            sender_latitude: draft.pickup.latitude,
            sender_longitude: draft.pickup.longitude,
          },
          sender_note: toNote(draft.pickup),
          receiver_note: toNote(draft.dropoff),
          receiver_details: {
            receiver_fullname: draft.dropoff.fullName.trim(),
            receiver_phone:
              normalizePhone(draft.dropoff.phone) ?? toInternationalPhone(draft.dropoff.phone),
            receiver_email: draft.dropoff.email.trim() || undefined,
            receiver_location: {
              address: draft.dropoff.address.trim(),
              state_id: locations.dropoff.stateId ?? undefined,
              city_id: locations.dropoff.cityId ?? undefined,
              latitude: draft.dropoff.latitude,
              longitude: draft.dropoff.longitude,
            },
          },
          parcel: {
            type: toBeParcelType(draft.parcel.types),
            short_description: draft.parcel.shortDescription.trim(),
            long_description: handlingNote(draft.parcel.types) ?? undefined,
            weight: draft.parcel.customWeight ? (draft.parcel.weight ?? 1) : 1,
            quantity: draft.parcel.quantity,
            worth: draft.parcel.worth ?? undefined,
            // BE rejects an image that carries both its upload id and its link.
            images: draft.parcel.images.map(({ id }) => ({ id })),
          },
          shipment_size_id: draft.parcel.sizeId ?? undefined,
          pickup_type: draft.pickupType,
          delivery_type: draft.deliveryType,
          priority: draft.priority,
          // Confirmed enum is API | Manual | Mobile; BE only told us Mobile is for the mobile
          // app. Using Manual as the closer fit for a person filling out a web form, not yet
          // confirmed with BE (docs/customer-app-plan.md 2.8).
          source: 'Manual',
          // BE only uses mode as a label ([TEST] in the email subject), so dev builds mark theirs.
          mode: isDevMode() ? 'demo' : 'live',
        }),
      );
      const record = readRecord(body);
      return {
        reference: readString(record, ['reference', 'ref']),
        authorizationUrl: readString(record, ['authorization_url', 'authorizationUrl']),
      };
    } catch (error) {
      throw new Error(parseApiError(error, "We couldn't place that order. Please try again."));
    }
  }

  uploadImages(files: FileList | File[]): Promise<ParcelImage[]> {
    return this.imageUpload.upload(files);
  }

  private toRate(
    source: unknown,
    sizeId: number | null,
    options: DeliveryOptions,
    quantity: number,
  ): CourierRate | null {
    const record = asBag(source);
    // Confirmed shape: the courier sits under hub.courier_business; company_name and uploads
    // (an array, can be empty with no logo) live there. Older guesses kept as a fallback.
    const hub = asBag(record['hub']);
    const courier = asBag(
      hub['courier_business'] ?? record['account'] ?? record['courier'] ?? record['business'],
    );
    // Newer shape: one entry per box size, each carrying its own totals. The older flat shape has none.
    const sizes = readList(record['sizes']).map(asBag);
    const size = sizes.find((s) => Number(s['shipment_size_id']) === sizeId) ?? sizes[0] ?? null;
    if (size && size['available'] === false) return null;
    const unitAmount = this.rateAmount(record, size, options);
    if (unitAmount === null) return null;
    const count = Math.max(1, Math.floor(quantity) || 1);
    const amount = unitAmount * count;
    const currency = readString(record, ['currency', 'currency_code']) ?? undefined;
    const durations = asBag(record['durations']);
    const timing = asBag(durations[options.priority ? 'priority' : 'standard']);
    return {
      rateId: readString(record, ['id', 'rate_id', '_id']) ?? '',
      courierName:
        readString(courier, ['company_name', 'companyName', 'business_name', 'name']) ??
        readString(record, ['courier_name', 'name']) ??
        'Courier',
      courierId: readString(courier, ['id', '_id']),
      logoUrl: readString(readList(courier['uploads'])[0], ['link', 'url']),
      amount,
      priceLabel: formatMoney(amount, currency) ?? 'Not available',
      quantityNote: count > 1 ? `${formatMoney(unitAmount, currency)} × ${count}` : null,
      // Pickup happens before the clock the customer sees really starts, so only delivery shows.
      // BE durations are hours (48 = 2 days; re-confirmed 2026-10-27), shown as days.
      deliveryWindow: this.daysLabel(timing['delivery_duration'] ?? record['delivery_duration']),
      rating: this.num(record['rating'] ?? courier['rating']),
      reviewCount: this.num(record['reviews'] ?? courier['reviews'] ?? record['review_count']),
      // BE sends none of rating, reviews or deliveries yet; `deliveries_made` is our proposed name.
      deliveriesMade: this.num(record['deliveries_made'] ?? courier['deliveries_made']),
    };
  }

  private daysLabel(hours: unknown): string | null {
    const value = this.num(hours);
    if (value === null) return null;
    const days = Math.round((value / 24) * 10) / 10;
    return `${days} day${days === 1 ? '' : 's'}`;
  }

  /**
   * What the order will be charged: the chosen pickup plus the chosen delivery option, plus the
   * priority extra. Null when this courier doesn't offer the choice.
   */
  private rateAmount(
    record: Record<string, unknown>,
    size: Record<string, unknown> | null,
    options: DeliveryOptions,
  ): number | null {
    const priorityExtra = this.num(asBag(asBag(record['extras'])['priority'])['cost']);
    if (options.priority && priorityExtra === null && !size) return null;

    if (size) {
      const pickup = this.optionCost(size['pickup_options'], options.pickupType);
      const delivery = this.optionCost(size['delivery_options'], options.deliveryType);
      if (pickup === null || delivery === null) return null;
      if (!options.priority) return pickup + delivery;
      return priorityExtra === null ? null : pickup + delivery + priorityExtra;
    }
    const flat = Number(record['amount'] ?? record['price'] ?? record['cost'] ?? 0);
    return options.priority && priorityExtra !== null ? flat + priorityExtra : flat;
  }

  private optionCost(options: unknown, type: string): number | null {
    const option = readList(options)
      .map(asBag)
      .find((item) => item['type'] === type);
    return this.num(option?.['cost']);
  }

  private num(value: unknown): number | null {
    const parsed = typeof value === 'string' ? Number(value) : value;
    return typeof parsed === 'number' && Number.isFinite(parsed) ? parsed : null;
  }

  private async options(path: string, includeSizeDetails = false): Promise<Option[]> {
    const body = await firstValueFrom(this.http.get(this.apiUrl(path)));
    return readList(body)
      .map((item): Option | null => {
        const bag = asBag(item);
        const id = Number(bag['id'] ?? bag['_id']);
        const label = readString(bag, ['name', 'title', 'label', 'size', 'description']);
        const details = includeSizeDetails ? sizeDetails(bag) : null;
        return Number.isFinite(id) && label ? { id, label, ...details } : null;
      })
      .filter((option): option is Option => option !== null);
  }
}

function sizeDetails(size: Record<string, unknown>): Pick<Option, 'dimensions' | 'weightRange'> {
  const dimension = asBag(size['dimension'] ?? size['dimensions'] ?? size);
  const dimensionUnit =
    readString(dimension, ['unit', 'symbol', 'length_unit', 'lengthUnit']) ??
    (typeof size['length_unit'] === 'string' ? size['length_unit'] : null) ??
    readString(asBag(size['length_unit'] ?? size['lengthUnit']), ['symbol', 'name']) ??
    'cm';
  const rangeMin = firstNumber(dimension, [
    'min_length',
    'length_min',
    'minimum_length',
    'length_from',
    'minLength',
    'lengthMin',
    'minimumLength',
    'lengthFrom',
    'min_length_cm',
    'length_min_cm',
    'minLengthCm',
    'lengthMinCm',
  ]);
  const rangeMax = firstNumber(dimension, [
    'max_length',
    'length_max',
    'maximum_length',
    'length_to',
    'maxLength',
    'lengthMax',
    'maximumLength',
    'lengthTo',
    'max_length_cm',
    'length_max_cm',
    'maxLengthCm',
    'lengthMaxCm',
  ]);
  const rangeUnit =
    readString(dimension, ['length_unit', 'lengthUnit', 'unit', 'symbol']) ?? dimensionUnit;
  const dimensions = ['length', 'width', 'height'].map((key) => Number(dimension[key]));
  const rangeText = readString(dimension, [
    'length_range',
    'lengthRange',
    'size_range',
    'sizeRange',
    'dimension_description',
  ]);
  const dimensionsLabel =
    rangeMin !== null && rangeMax !== null && rangeUnit
      ? `${rangeMin} ${rangeUnit} - ${rangeMax} ${rangeUnit}`
      : dimensions.every((value) => Number.isFinite(value) && value > 0) && dimensionUnit
        ? `${dimensions.join(' x ')} ${dimensionUnit}`
        : (rangeText ??
          readString(size, [
            'dimensions',
            'dimension_description',
            'dimensionDescription',
            'length_range',
            'lengthRange',
            'size_range',
            'sizeRange',
          ]));
  const minimumWeight = firstNumber(size, ['min_weight', 'minimum_weight', 'minWeight']);
  const maximumWeight = firstNumber(size, ['max_weight', 'maximum_weight', 'maxWeight']);
  const weight =
    size['average_weight'] ??
    size['averageWeight'] ??
    size['avg_weight'] ??
    size['avgWeight'] ??
    size['weight'];
  const weightBag = asBag(weight);
  const weightValue = weightBag['value'] ?? weightBag['amount'] ?? weight;
  const weightUnit =
    readString(weightBag, ['unit', 'symbol']) ??
    (typeof (size['weight_unit'] ?? size['weightUnit']) === 'string'
      ? String(size['weight_unit'] ?? size['weightUnit'])
      : null) ??
    readString(asBag(size['weight_unit'] ?? size['weightUnit']), ['symbol', 'name']);
  const resolvedWeightUnit = weightUnit ?? 'kg';
  const weightRange =
    minimumWeight !== null && maximumWeight !== null
      ? `${minimumWeight} - ${maximumWeight} ${resolvedWeightUnit}`
      : typeof weightValue === 'string' || typeof weightValue === 'number'
        ? weightUnit || (typeof weightValue === 'string' && /[a-z]/i.test(weightValue))
          ? `${String(weightValue)}${resolvedWeightUnit ? ` ${resolvedWeightUnit}` : ''}`
          : null
        : null;
  return {
    dimensions: dimensionsLabel,
    weightRange,
  };
}

function firstNumber(record: Record<string, unknown>, keys: string[]): number | null {
  for (const key of keys) {
    const value = Number(record[key]);
    if (record[key] !== undefined && record[key] !== null && Number.isFinite(value)) return value;
  }
  return null;
}
