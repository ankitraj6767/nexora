'use server';

import { api, ApiError } from '@/lib/api';
import {
  TEXT_FIELDS,
  changedText,
  profileText,
  validProfileBase,
  sameLinks,
  normalizeLinks,
  matchesTextMutation,
  type TextValues,
  type ProfileText,
} from './profile-text-receipt';
import { isUuid, ownAuthorId } from '../content/post-receipt';
import { checkedTicket, type LibraryTicket } from '../library/upload-receipt';
import {
  imageAsset,
  ownProfileImage,
  validSlot,
  type ImageSlot,
  type ImageAsset,
  type ProfileImage,
} from './profile-image-receipt';

/**
 * Profile writes: the text fields through `PATCH /users/me/profile`, and the avatar and cover through the ordinary
 * upload path — a ticket here, the bytes straight from the browser to storage, completion here, then the profile
 * patch. The bytes never pass through this server; only a few hundred bytes of JSON do.
 */

export interface ProfileFormState {
  error?: string;
  fieldErrors?: Record<string, string>;
  saved?: ProfileText;
  check?: true;
}
const READ = { method: 'GET', cache: 'no-store', expectedStatus: 200 } as const;
async function ownText(): Promise<ProfileText | null> {
  return profileText(await api<unknown>('/api/v1/users/me', READ));
}
export async function readProfileText(owner: string): Promise<ProfileFormState> {
  if (!isUuid(owner)) return { error: 'Your current profile could not be confirmed.' };
  try {
    const saved = await ownText();
    if (saved?.userId === owner) return { saved };
  } catch {
    /* no fallback to blank profile */
  }
  return { error: 'Your current profile could not be confirmed.' };
}
export async function updateProfile(
  base: ProfileText,
  draft: TextValues,
  orderedLinks?: ProfileText['links'],
): Promise<ProfileFormState> {
  if (
    !validProfileBase(base) ||
    !draft ||
    TEXT_FIELDS.some((field) => typeof draft[field] !== 'string')
  )
    return { error: 'Open your own profile again before saving.' };
  if (!draft.displayName.trim())
    return { fieldErrors: { displayName: 'Your name can’t be empty.' } };
  const changes = changedText(base, draft, orderedLinks !== undefined);
  const normalized = orderedLinks === undefined ? undefined : normalizeLinks(orderedLinks);
  // Unchanged native links need no revalidation or replacement.
  const unchanged =
    Array.isArray(orderedLinks) &&
    orderedLinks.length === base.links.length &&
    orderedLinks.every(
      (row, i) => row?.url === base.links[i]?.url && row?.label === base.links[i]?.label,
    );
  const linksChanged =
    normalized !== undefined && !unchanged && !sameLinks(base.links, normalized.links);
  if (normalized && Object.keys(normalized.errors).length && !unchanged)
    return { error: 'Some details need fixing.', fieldErrors: normalized.errors };
  let latest: ProfileText | null;
  try {
    latest = await ownText();
  } catch {
    return { error: 'Your profile could not be checked. No change was attempted.' };
  }
  if (
    latest?.userId !== base.userId ||
    (linksChanged && !sameLinks(latest.links, base.links)) ||
    TEXT_FIELDS.some(
      (field) =>
        changes[field] !== undefined &&
        (latest.values[field] !== base.values[field] ||
          (field === 'websiteUrl' && !sameLinks(latest.links, base.links))),
    )
  ) {
    return {
      error:
        'Your profile changed since opening this form. No change was attempted. Check the current profile.',
      check: true,
    };
  }
  if (Object.keys(changes).length === 0 && !linksChanged) return { saved: latest };
  try {
    const result = profileText(
      await api<unknown>('/api/v1/users/me/profile', {
        method: 'PATCH',
        body: { ...changes, ...(linksChanged ? { links: orderedLinks } : {}) },
        expectedStatus: 200,
        ...(orderedLinks !== undefined ? { noRetry: true } : {}),
      }),
    );
    if (
      result &&
      matchesTextMutation(latest, changes, result, linksChanged ? normalized.links : undefined)
    )
      return { saved: result };
  } catch (error) {
    if (
      error instanceof ApiError &&
      error.status >= 400 &&
      error.status < 500 &&
      ![404, 408, 409].includes(error.status)
    ) {
      const fieldErrors = Object.fromEntries(
        error.fieldErrors.map((detail) => [detail.field, detail.message]),
      );
      return {
        error: error.fieldErrors.length > 0 ? 'Some details need fixing.' : error.readable,
        fieldErrors,
      };
    }
  }
  return {
    error:
      'The profile change could not be confirmed. Check your current profile before trying again.',
    check: true,
  };
}

export interface ImageActionOutcome {
  error?: string;
  check?: true;
  image?: ProfileImage;
}
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const imageOwnerUnavailable = {
  error:
    'The original profile account could not be confirmed. Review your session before continuing.',
};
async function currentImageOwner(owner: string): Promise<boolean> {
  return ownAuthorId(await api<unknown>('/api/v1/users/me', READ)) === owner;
}
export async function requestImageTicket(
  owner: string,
  contentType: string,
  byteSize: number,
): Promise<{ ticket?: LibraryTicket; error?: string }> {
  if (!IMAGE_TYPES.includes(contentType) || !Number.isSafeInteger(byteSize) || byteSize <= 0)
    return { error: 'Choose a nonempty JPEG, PNG or WebP image.' };
  if (!isUuid(owner)) return imageOwnerUnavailable;
  try {
    if (!(await currentImageOwner(owner))) return imageOwnerUnavailable;
    const ticket = checkedTicket(
      await api<unknown>('/api/v1/media/tickets', {
        method: 'POST',
        body: { contentType, byteSize },
        expectedStatus: 201,
      }),
    );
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
async function assetReceipt(
  assetId: string,
  complete: boolean,
): Promise<{ asset?: ImageAsset; error?: string }> {
  if (!isUuid(assetId)) return { error: 'That image could not be identified.' };
  try {
    const raw = await api<unknown>(`/api/v1/media/${assetId}${complete ? '/complete' : ''}`, {
      method: complete ? 'POST' : 'GET',
      cache: 'no-store',
      expectedStatus: 200,
    });
    const asset = imageAsset(raw, assetId);
    return asset
      ? { asset }
      : { error: 'The image upload could not be verified. The old image has not been changed.' };
  } catch (error) {
    return {
      error:
        error instanceof ApiError
          ? error.readable
          : 'The upload could not be confirmed. Check its status before retrying.',
    };
  }
}
async function ownedAssetReceipt(
  owner: string,
  assetId: string,
  complete: boolean,
): Promise<{ asset?: ImageAsset; error?: string }> {
  if (!isUuid(owner)) return imageOwnerUnavailable;
  if (!isUuid(assetId)) return { error: 'That image could not be identified.' };
  try {
    if (!(await currentImageOwner(owner))) return imageOwnerUnavailable;
    return await assetReceipt(assetId, complete);
  } catch {
    return imageOwnerUnavailable;
  }
}
export async function completeProfileImage(owner: string, assetId: string) {
  return ownedAssetReceipt(owner, assetId, true);
}
export async function readProfileImageAsset(owner: string, assetId: string) {
  return ownedAssetReceipt(owner, assetId, false);
}
export async function readProfileImage(
  owner: string,
  slot: ImageSlot,
): Promise<ImageActionOutcome> {
  if (!isUuid(owner)) return imageOwnerUnavailable;
  if (!validSlot(slot)) return { error: 'Invalid image slot.' };
  try {
    const image = ownProfileImage(await api<unknown>('/api/v1/users/me', READ), slot);
    if (image?.userId === owner) return { image };
  } catch {
    /* no unverified image */
  }
  return { error: 'Your current profile image could not be confirmed.' };
}
const imageUnknown: ImageActionOutcome = {
  error:
    'The profile image change could not be confirmed. Check your current profile image before retrying.',
  check: true,
};
async function changeImage(
  owner: string,
  slot: ImageSlot,
  expectedId: string | null,
  newId: string | null,
): Promise<ImageActionOutcome> {
  if (
    !validSlot(slot) ||
    (expectedId !== null && !isUuid(expectedId)) ||
    (newId !== null && !isUuid(newId))
  )
    return { error: 'Invalid image selection.' };
  if (!isUuid(owner)) return imageOwnerUnavailable;
  const current = await readProfileImage(owner, slot);
  if (!current.image)
    return { error: 'Your current profile image could not be checked. No change was attempted.' };
  if (current.image.assetId !== expectedId)
    return {
      error: 'The profile image changed since this page was opened. No change was attempted.',
      check: true,
    };
  if (newId !== null) {
    // Same server action: the native current slot read above already proved the original actor.
    const result = await assetReceipt(newId, false);
    if (result.asset?.status !== 'READY')
      return {
        error: 'The new image is not confirmed ready. Your existing image has not been changed.',
      };
  }
  if (newId === current.image.assetId) return { image: current.image };
  const body =
    newId === null
      ? slot === 'avatar'
        ? { clearAvatar: true }
        : { clearCover: true }
      : slot === 'avatar'
        ? { avatarMediaId: newId }
        : { coverMediaId: newId };
  try {
    const image = ownProfileImage(
      await api<unknown>('/api/v1/users/me/profile', {
        method: 'PATCH',
        body,
        expectedStatus: 200,
      }),
      slot,
    );
    return image?.userId === current.image.userId &&
      image.assetId === newId &&
      (newId === null || (image.status === 'READY' && image.kind === 'IMAGE'))
      ? { image }
      : imageUnknown;
  } catch (error) {
    if (
      error instanceof ApiError &&
      error.status >= 400 &&
      error.status < 500 &&
      ![404, 408, 409].includes(error.status)
    )
      return { error: error.readable };
    return imageUnknown;
  }
}
export async function attachProfileImage(
  owner: string,
  slot: ImageSlot,
  assetId: string,
  expectedId: string | null,
) {
  if (!isUuid(assetId)) return { error: 'Invalid image selection.' };
  return changeImage(owner, slot, expectedId, assetId);
}
export async function removeProfileImage(
  owner: string,
  slot: ImageSlot,
  expectedId: string | null,
) {
  return changeImage(owner, slot, expectedId, null);
}
