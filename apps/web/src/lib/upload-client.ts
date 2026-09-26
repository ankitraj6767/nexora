/**
 * The browser half of an upload: a PUT straight to object storage, with progress and cancellation.
 *
 * `XMLHttpRequest` rather than `fetch` because only XHR reports upload progress. `Content-Length` from the
 * ticket's headers is deliberately not set — it is a forbidden header in browsers, and the browser sets the
 * exact length of the Blob itself, which is what the signature pins.
 */

export const ACCEPTED_IMAGE_TYPES = ['image/jpeg', 'image/png'] as const;

/** Mirrors `nexora.limits.max-image-bytes` (25 MiB). The server re-checks; this saves a wasted upload. */
export const MAX_IMAGE_BYTES = 25 * 1024 * 1024;

export interface UploadHandle {
  promise: Promise<void>;
  abort: () => void;
}

export class UploadAborted extends Error {
  constructor() {
    super('Upload cancelled');
    this.name = 'UploadAborted';
  }
}

export function putToStorage(
  url: string,
  method: string,
  headers: Record<string, string>,
  file: Blob,
  onProgress: (fraction: number) => void,
): UploadHandle {
  const xhr = new XMLHttpRequest();
  const promise = new Promise<void>((resolve, reject) => {
    xhr.open(method || 'PUT', url);
    for (const [name, value] of Object.entries(headers)) {
      if (name.toLowerCase() === 'content-length' || name.toLowerCase() === 'host') {
        continue;
      }
      xhr.setRequestHeader(name, value);
    }
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) {
        onProgress(event.loaded / event.total);
      }
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress(1);
        resolve();
      } else {
        reject(new Error(`Storage refused the upload (${xhr.status}).`));
      }
    };
    xhr.onerror = () => reject(new Error('The upload was interrupted. Check your connection.'));
    xhr.onabort = () => reject(new UploadAborted());
    xhr.send(file);
  });
  return { promise, abort: () => xhr.abort() };
}

/** Why a file cannot be attached, before any network call, or null when it can. */
export function precheck(file: File): string | null {
  if (!(ACCEPTED_IMAGE_TYPES as readonly string[]).includes(file.type)) {
    return `${file.name}: only JPEG and PNG photos can be added right now.`;
  }
  if (file.size === 0) {
    return `${file.name} is empty.`;
  }
  if (file.size > MAX_IMAGE_BYTES) {
    return `${file.name} is larger than 25 MB.`;
  }
  return null;
}
