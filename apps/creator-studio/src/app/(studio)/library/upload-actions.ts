'use server';

import { api, ApiError } from '@/lib/api';
import { isUuid, ownAuthorId } from '../content/post-receipt';
import {
  acceptsVisual,
  checkedTicket,
  checkedUpload,
  type LibraryTicket,
  type LibraryUpload,
} from './upload-receipt';

const READ = { method: 'GET', expectedStatus: 200, cache: 'no-store' } as const;
const ownerChanged = {
  error:
    'The upload belongs to a different or unconfirmed account. Review your session before continuing.',
};

async function currentOwner(owner: string): Promise<boolean> {
  return ownAuthorId(await api<unknown>('/api/v1/users/me', READ)) === owner;
}

export async function issueLibraryUpload(
  owner: string,
  type: string,
  size: number,
): Promise<{ ticket?: LibraryTicket; error?: string }> {
  if (!acceptsVisual(type, size))
    return { error: 'Choose a supported, nonempty photo, GIF or video.' };
  if (!isUuid(owner)) return ownerChanged;
  try {
    if (!(await currentOwner(owner))) return ownerChanged;
    const result = await api<unknown>('/api/v1/media/tickets', {
      method: 'POST',
      body: { contentType: type, byteSize: size },
      expectedStatus: 201,
    });
    const ticket = checkedTicket(result);
    return ticket
      ? { ticket }
      : { error: 'The upload ticket could not be verified. No file was sent.' };
  } catch (error) {
    return {
      error:
        error instanceof ApiError
          ? error.readable
          : 'The upload service is unavailable. No file was sent.',
    };
  }
}

async function ownReceipt(
  owner: string,
  assetId: string,
  complete: boolean,
): Promise<{ upload?: LibraryUpload; error?: string }> {
  if (!isUuid(assetId)) return { error: 'That upload could not be identified.' };
  if (!isUuid(owner)) return ownerChanged;
  try {
    if (!(await currentOwner(owner))) return ownerChanged;
    const result = await api<unknown>(`/api/v1/media/${assetId}${complete ? '/complete' : ''}`, {
      method: complete ? 'POST' : 'GET',
      cache: 'no-store',
      expectedStatus: 200,
    });
    const upload = checkedUpload(result, assetId);
    return upload
      ? { upload }
      : { error: 'The upload status could not be verified. Check it before retrying.' };
  } catch (error) {
    return {
      error:
        error instanceof ApiError
          ? error.readable
          : 'The upload status is unavailable. Check it before retrying.',
    };
  }
}

export async function finishLibraryUpload(owner: string, assetId: string) {
  return ownReceipt(owner, assetId, true);
}
export async function readLibraryUpload(owner: string, assetId: string) {
  return ownReceipt(owner, assetId, false);
}
