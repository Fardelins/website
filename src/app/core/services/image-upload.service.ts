import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { parseApiError } from '@core/auth/auth.models';
import { AuthService } from '@core/auth/auth.service';
import { injectLogisticsApiUrl } from '@core/services/logistics-api.config';
import { readList, readString } from '@features/deliveries/deliveries.model';
import { compressImage } from '@shared/utils/compress-image';

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

export interface UploadedImage {
  id: string;
  link: string;
}

@Injectable({ providedIn: 'root' })
export class ImageUploadService {
  private readonly http = inject(HttpClient);
  private readonly auth = inject(AuthService);
  private readonly apiUrl = injectLogisticsApiUrl();

  async upload(files: FileList | File[]): Promise<UploadedImage[]> {
    if (this.auth.isMockSession()) {
      return Array.from(files).map((file, index) => ({
        id: `demo-image-${Date.now()}-${index}`,
        link: URL.createObjectURL(file),
      }));
    }
    const prepared = await Promise.all(Array.from(files).map(compressImage));
    if (prepared.some((file) => file.size > MAX_IMAGE_BYTES)) {
      throw new Error('One of those photos is too large. Please pick one under 10 MB.');
    }
    const form = new FormData();
    prepared.forEach((file) => form.append('images', file, file.name));

    let body: unknown;
    try {
      body = await firstValueFrom(
        this.http.post(this.apiUrl('/upload/multiple-images/shipments'), form),
      );
    } catch (error) {
      throw new Error(parseApiError(error, "We couldn't upload those images. Please try again."));
    }
    const images = readList(body)
      .map((item) => ({
        id: readString(item, ['id', '_id']) ?? '',
        link: readString(item, ['link', 'url', 'path']) ?? '',
      }))
      .filter((image) => image.id && image.link);
    if (!images.length) throw new Error("We couldn't upload those images. Please try again.");
    return images;
  }
}
