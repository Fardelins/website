import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Injectable, inject, isDevMode } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { injectLogisticsApiUrl } from '@core/services/logistics-api.config';
import { parseApiError, parseUser } from '@core/auth/auth.models';
import { TokenStore } from '@core/auth/token-store';
import { DEV_USER } from '@core/auth/dev-mock';
import {
  asBag,
  formatDate,
  formatMoney,
  formatTime,
  hasNextPage,
  readList,
  readString,
} from '@features/deliveries/deliveries.model';
import { MOCK_TRANSACTIONS } from '@features/transactions/transactions.mock';

const TRANSACTION_PAGE_SIZE = 100;
const MAX_TRANSACTION_PAGES = 10;

function createdTime(record: Record<string, unknown>): number {
  return Date.parse(String(record['created_at'] ?? record['createdAt'] ?? '')) || 0;
}

function paidMatch(rows: Transaction[], trackingId: string): Transaction | null {
  return (
    rows.find(
      (row) =>
        row.trackingId === trackingId && /^(paid|success|successful|completed)$/i.test(row.status),
    ) ?? null
  );
}

export interface Transaction {
  id: string;
  reference: string;
  trackingId: string | null;
  /** How it was paid, as BE names it (for example "paystack"). */
  method?: string | null;
  /** How Paystack took the money (card, bank_transfer), when BE's gateway record says. */
  channel?: string | null;
  description: string;
  amount: number;
  amountLabel: string;
  dateLabel: string;
  timeLabel: string;
  status: string;
  credit: boolean;
}

// BE files a document by this exact name and rejects any other.
const BE_DOCUMENT_NAMES: Record<string, string> = {
  NIN: 'national identity management',
  Passport: 'international passport',
  "Driver's Licence": "driver's licence",
  "Voter's Card": "voter's card",
};

const DOCUMENT_ERRORS: Record<string, string> = {
  DOCUMENT_UNSUPPORTED: "That document type isn't supported yet.",
  DOCUMENT_NUMBER_INVALID: "That number doesn't match the format for this document.",
  DOCUMENT_ALREADY_EXISTS: "You've already submitted this document.",
  DOCUMENT_NOT_FOUND: "We couldn't find that document. Refresh the page and try again.",
  DOCUMENT_FILE_REQUIRED: 'Choose a file to upload.',
  DOCUMENT_FILE_TYPE_INVALID: 'Use a JPG or PDF file.',
  DOCUMENT_FILE_TOO_LARGE: 'Use a file smaller than 3 MB.',
  DOCUMENT_EXPIRY_INVALID: "That expiry date isn't valid.",
};

// BE's message text varies by route, so its stable `code` picks our wording, then the status.
function uploadErrorMessage(error: unknown): string {
  const status = error instanceof HttpErrorResponse ? error.status : 0;
  const code = asBag(error instanceof HttpErrorResponse ? error.error : null)['code'];
  if (typeof code === 'string' && DOCUMENT_ERRORS[code]) return DOCUMENT_ERRORS[code];
  if (status === 409) return "You've already submitted this document.";
  if (status === 400) return 'Use a JPG or PDF file under 3 MB, with the whole document visible.';
  return parseApiError(error, "We couldn't upload that document.");
}

function documentLabel(beName: string): string {
  return (
    Object.keys(BE_DOCUMENT_NAMES).find((label) => BE_DOCUMENT_NAMES[label] === beName) ?? beName
  );
}

export interface VerificationDoc {
  id: string;
  type: string;
  status: string;
  uploadedLabel: string;
  /** Only ever shown masked. */
  identifier?: string;
  rejectionReason?: string;
}

@Injectable({ providedIn: 'root' })
export class ProfileService {
  private readonly http = inject(HttpClient);
  private readonly apiUrl = injectLogisticsApiUrl();
  private readonly store = inject(TokenStore);
  private readonly mockDocuments: VerificationDoc[] = [];

  async update(patch: Record<string, unknown>): Promise<void> {
    if (this.isMockSession()) {
      const current = this.store.user();
      if (current) {
        this.store.setUser({
          ...current,
          firstName: String(patch['first_name'] ?? current.firstName),
          lastName: String(patch['last_name'] ?? current.lastName),
          phone: String(patch['phone'] ?? current.phone ?? ''),
        });
      }
      return;
    }

    try {
      const body = await firstValueFrom(this.http.patch(this.apiUrl('/user/me'), patch));
      const user = parseUser(asBag(body)['data'] ?? body, this.store.user()?.emailVerified ?? true);
      if (user) this.store.setUser(user);
    } catch (error) {
      throw new Error(parseApiError(error, "We couldn't save those changes."));
    }
  }

  /** Null when it can't be told, so the save itself stays the judge. */
  async usernameAvailable(username: string): Promise<boolean | null> {
    if (this.isMockSession()) return true;
    try {
      const body = await firstValueFrom(
        this.http.get(this.apiUrl(`/user/username-available/${encodeURIComponent(username)}`)),
      );
      // No response schema in the spec, so accept a bare boolean or an `available` flag.
      const data = asBag(body)['data'] ?? body;
      const flag =
        typeof data === 'boolean'
          ? data
          : (asBag(data)['available'] ?? asBag(data)['is_available']);
      return typeof flag === 'boolean' ? flag : null;
    } catch {
      return null;
    }
  }

  /** Sets the @handle the account's QR code and scanned link are built on. */
  async updateUsername(username: string): Promise<void> {
    const current = this.store.user();
    if (!this.isMockSession()) {
      try {
        await firstValueFrom(this.http.patch(this.apiUrl('/user/username'), { username }));
      } catch (error) {
        throw new Error(parseApiError(error, "We couldn't save that username."));
      }
    }
    if (current) this.store.setUser({ ...current, username });
  }

  async deleteAccount(): Promise<void> {
    if (this.isMockSession()) return;
    try {
      await firstValueFrom(this.http.delete(this.apiUrl('/user/me')));
    } catch (error) {
      throw new Error(parseApiError(error, "We couldn't delete your account."));
    }
  }

  async uploadAvatar(file: File): Promise<void> {
    if (this.isMockSession()) return;

    const form = new FormData();
    form.append('image', file, file.name);
    try {
      const body = await firstValueFrom(this.http.post(this.apiUrl('/upload/avatar'), form));
      const data = asBag(body)['data'] ?? body;
      const user = parseUser(data);
      if (user) {
        this.store.setUser(user);
      } else if (typeof data === 'string' && this.store.user()) {
        this.store.setUser({ ...this.store.user()!, avatarUrl: data });
      }
    } catch (error) {
      throw new Error(parseApiError(error, "We couldn't upload that photo."));
    }
  }

  async updatePassword(currentPassword: string, newPassword: string): Promise<void> {
    if (this.isMockSession()) return;

    try {
      await firstValueFrom(
        this.http.patch(this.apiUrl('/user/update-password'), {
          old_password: currentPassword,
          password: newPassword,
        }),
      );
    } catch (error) {
      throw new Error(parseApiError(error, "We couldn't change your password."));
    }
  }

  async transactions(): Promise<Transaction[]> {
    if (this.isMockSession()) return MOCK_TRANSACTIONS;

    const rows: Transaction[] = [];
    for (let page = 1; page <= MAX_TRANSACTION_PAGES; page++) {
      const body = await this.transactionPage(page);
      rows.push(...readList(body).map((item) => this.toTransaction(item)));
      if (!hasNextPage(body)) break;
    }
    return rows;
  }

  /** The completed payment for one parcel, or null. Stops paging as soon as it is found. */
  async paymentFor(trackingId: string): Promise<Transaction | null> {
    if (this.isMockSession()) return paidMatch(MOCK_TRANSACTIONS, trackingId);

    for (let page = 1; page <= MAX_TRANSACTION_PAGES; page++) {
      const body = await this.transactionPage(page);
      const found = paidMatch(
        readList(body).map((item) => this.toTransaction(item)),
        trackingId,
      );
      if (found) return found;
      if (!hasNextPage(body)) break;
    }
    return null;
  }

  private transactionPage(page: number): Promise<unknown> {
    return firstValueFrom(
      this.http.get(this.apiUrl('/user/transactions'), {
        params: { page: String(page), limit: String(TRANSACTION_PAGE_SIZE) },
      }),
    );
  }

  private toTransaction(item: unknown): Transaction {
    const record = asBag(item);
    // BE rows are payments for shipments: { id, payment_method, amount, admin_fee, status, mode,
    // shipment_id, created_at, transaction }. `transaction` (the gateway record, with the
    // reference) is null until the payment has actually been attempted.
    const gateway = asBag(record['transaction']);
    const paysShipment = Boolean(readString(record, ['shipment_id', 'shipmentId']));
    const amount = Number(record['amount'] ?? record['value'] ?? 0);
    const type = readString(record, ['type', 'direction', 'entry']) ?? '';
    const timestamp = record['created_at'] ?? record['createdAt'] ?? record['date'];
    const id = readString(record, ['id', '_id']) ?? '';
    return {
      id,
      reference:
        readString(gateway, ['transaction_id', 'reference', 'ref', 'transaction_ref']) ??
        readString(record, ['reference', 'ref', 'transaction_ref']) ??
        id,
      trackingId: readString(record, [
        'tracking_id',
        'trackingId',
        'delivery_tracking_id',
        'parcel_tracking_id',
      ]),
      method: readString(record, ['payment_method', 'paymentMethod', 'method']),
      channel: readString(gateway, ['channel', 'payment_channel']),
      description:
        readString(record, ['description', 'narration', 'title', 'purpose']) ??
        (paysShipment ? 'Delivery Payment' : 'Transaction'),
      amount: Math.abs(amount),
      amountLabel:
        formatMoney(amount, readString(record, ['currency', 'currency_code']) ?? undefined) ?? '—',
      dateLabel: formatDate(timestamp),
      timeLabel: formatTime(timestamp),
      status: readString(record, ['status', 'state']) ?? 'pending',
      // Paying for a shipment is money out even though BE stores the amount as positive.
      credit: !paysShipment && (/credit|\bin\b|deposit|refund/i.test(type) || amount > 0),
    };
  }

  async documents(): Promise<VerificationDoc[]> {
    if (this.isMockSession()) return [...this.mockDocuments];

    try {
      // Not /verification-document/customer-documents: that one serves the accepted-ID-types
      // catalog (name/country/url, no id or status), not the signed-in user's own submissions.
      const body = await firstValueFrom(this.http.get(this.apiUrl('/verification-document')));
      return readList(body)
        .map((item) => asBag(item))
        .filter((record) => readString(record, ['id', '_id', 'status', 'state']))
        .sort((a, b) => createdTime(b) - createdTime(a))
        .map((record) => ({
          id: readString(record, ['id', '_id']) ?? '',
          // `type` is BE's own bucket ("domestic"), `name` is the ID type the customer picked.
          type: documentLabel(readString(record, ['name', 'document_type', 'type']) ?? 'Document'),
          status: readString(record, ['status', 'state']) ?? 'pending',
          uploadedLabel: formatDate(record['created_at'] ?? record['createdAt']),
          identifier: readString(record, ['unique_identifier']) ?? undefined,
          rejectionReason: readString(record, ['rejection_reason']) ?? undefined,
        }));
    } catch {
      return [];
    }
  }

  async uploadDocument(file: File, type: string, uniqueIdentifier: string): Promise<void> {
    if (this.isMockSession()) {
      this.mockDocuments.unshift({
        id: `mock-document-${Date.now()}`,
        type,
        status: 'pending',
        uploadedLabel: new Intl.DateTimeFormat('en', { dateStyle: 'medium' }).format(new Date()),
      });
      return;
    }

    const form = new FormData();
    form.append('name', BE_DOCUMENT_NAMES[type] ?? type);
    form.append('unique_identifier', uniqueIdentifier);
    form.append('document', file, file.name);
    try {
      // BE only accepts `user` or `courier` here (Swagger lists no values); `customer` is a 400.
      await firstValueFrom(this.http.post(this.apiUrl('/verification-document/upload/user'), form));
    } catch (error) {
      throw new Error(uploadErrorMessage(error));
    }
  }

  /** BE re-validates whatever is sent and puts the document back into review. */
  async updateDocument(
    doc: VerificationDoc,
    changes: { identifier?: string; file?: File },
  ): Promise<void> {
    if (this.isMockSession()) return;

    const form = new FormData();
    if (changes.identifier) form.append('unique_identifier', changes.identifier);
    if (changes.file) form.append('document', changes.file, changes.file.name);
    try {
      await firstValueFrom(
        this.http.patch(this.apiUrl(`/verification-document/user/${doc.id}`), form),
      );
    } catch (error) {
      throw new Error(uploadErrorMessage(error));
    }
  }

  async deleteDocument(id: string): Promise<void> {
    if (this.isMockSession()) {
      const index = this.mockDocuments.findIndex((doc) => doc.id === id);
      if (index >= 0) this.mockDocuments.splice(index, 1);
      return;
    }

    try {
      await firstValueFrom(this.http.delete(this.apiUrl(`/verification-document/${id}`)));
    } catch (error) {
      throw new Error(parseApiError(error, "We couldn't delete that document."));
    }
  }

  private isMockSession(): boolean {
    return isDevMode() && this.store.user()?.id === DEV_USER.id;
  }
}
