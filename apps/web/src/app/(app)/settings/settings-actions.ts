'use server';

import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import type { ImageLike, ProfileLink, ProfileView, ProfileViewWithLinks } from '@/lib/types';
import { getMetaConfig } from '@/lib/meta';
import { getT } from '@/i18n/server';
import type { MessageKey } from '@/i18n/translate';
import type { ActionResult } from '../actions';
import { verifyCurrentStepUpScope } from './security/step-up-actions';
import { readPrivacyCatalogue, privacyKey, privacyEnum } from './privacy/privacy-catalogue';
import { readProfileScope } from './profile/profile-scope';
import { parseProfileLinks, exactProfileLinks } from './profile/profile-receipts';

import { editableGuideProfileFields } from '../onboarding/profile-draft';

function failure(error: unknown, fallback: string): ActionResult {
  if (error instanceof ApiError) {
    return { ok: false, error: error.message, code: error.code };
  }
  return { ok: false, error: fallback };
}

/**
 * Updates the viewer's own profile.
 *
 * <h2>Three-valued fields</h2>
 * The API's PATCH is deliberately three-valued: a field absent means "leave alone", present with a value
 * means "set", and present-but-empty means "clear". A form may show only some fields, so only submitted fields go on the wire. For submitted
 * fields, an empty string for a cleared field is preserved rather than omitting it — omitting would make clearing a bio
 * impossible, which is exactly the case somebody deleting personal information needs.
 *
 * That is also why this does not strip empty values: the empty string is meaningful here.
 *
 * <h2>Display name is the exception</h2>
 * It has no "clear": blank is refused (`BLANK`), as are names over the configured length (`TOO_LONG`, counted
 * in code points) and names with invisible or bidi-control characters (`INVALID_CHARACTERS`). It is sent only
 * when the form carried the field, and a refusal comes back tagged with the field so the form can put the
 * message beside the input. Resubmitting the current name is a no-op server-side.
 */
export interface ProfileActionResult extends ActionResult {
  /** The field the server refused, when it named one the form renders inline. */
  field?: 'displayName' | 'links' | 'birthday';
  /** True only after a confirmed save — not on the form's first render. */
  saved?: boolean;
  /** The profile PATCH was confirmed, but the separate birthday visibility update was not. */
  profileSaved?: true;
}

/** The first field error on `links…` (`links`, `links[2].url`), with the server's presentable message. */
function firstLinkError(error: ApiError): { code: string; message: string } | undefined {
  if (!Array.isArray(error.details)) return undefined;
  const match = (error.details as { field?: string; code?: string; message?: string }[]).find(
    (detail) => typeof detail.field === 'string' && detail.field.startsWith('links'),
  );
  return match
    ? { code: match.code ?? 'INVALID', message: match.message ?? error.message }
    : undefined;
}

const DISPLAY_NAME_CODES = {
  BLANK: 'settings.displayNameBlank',
  TOO_LONG: 'settings.displayNameTooLong',
  INVALID_CHARACTERS: 'settings.displayNameInvalid',
} as const satisfies Record<string, MessageKey>;

const birthdayVisibilityKey = 'privacy.profile.birthday_visibility';

function confirmsBirthdayVisibility(response: unknown, expected: string): boolean {
  if (
    !response ||
    typeof response !== 'object' ||
    !('minor' in response) ||
    typeof response.minor !== 'boolean' ||
    !('settings' in response) ||
    !Array.isArray(response.settings)
  )
    return false;
  const entries: unknown[] = response.settings;
  const exact = entries.filter(
    (entry): entry is Record<string, unknown> =>
      entry !== null &&
      typeof entry === 'object' &&
      'key' in entry &&
      entry.key === birthdayVisibilityKey,
  );
  return (
    exact.length === 1 &&
    exact[0]?.kind === 'LEVEL' &&
    exact[0].value === expected &&
    exact[0].explicit === true
  );
}

export async function updateProfile(
  _previous: ProfileActionResult,
  data: FormData,
): Promise<ProfileActionResult> {
  return saveOwnedProfile(data);
}

/** The guide reads the next document through the no-store API. Revalidating its current
 * Flight tree would retire the confirmed action state before the explicit continuation. */
export async function updateOnboardingProfile(
  _previous: ProfileActionResult,
  data: FormData,
): Promise<ProfileActionResult> {
  const permitted = new Set<string>([
    'expectedProfileUserId',
    'expectedProfileBinding',
    'handle',
    ...editableGuideProfileFields,
  ]);
  if ([...data.keys()].some((key) => !permitted.has(key)))
    return { ok: false, error: (await getT())('settings.profilePage.saveUnconfirmed') };
  return saveOwnedProfile(data);
}

/** Both settings and onboarding preserve their exact action receipt rather than revalidating
 * the current Flight tree. Their explicit document readback uses the authoritative no-store API. */
async function saveOwnedProfile(data: FormData): Promise<ProfileActionResult> {
  const t = await getT();
  const uncertain = () => ({
    ok: false,
    code: 'PROFILE_SAVE_UNCONFIRMED',
    error: t('settings.profilePage.saveUnconfirmed'),
  });
  const field = (name: string): string => {
    const value = data.get(name);
    return typeof value === 'string' ? value.trim() : '';
  };
  const userId = data.get('expectedProfileUserId');
  const binding = data.get('expectedProfileBinding');
  const expectedHandle = data.get('handle');
  if (typeof userId !== 'string' || typeof binding !== 'string') return uncertain();
  const owner = await readProfileScope(
    userId,
    binding,
    typeof expectedHandle === 'string' && expectedHandle !== '' ? expectedHandle : undefined,
  );
  if (!owner) return uncertain();
  // Settings submits the rendered baseline; onboarding already submits only deliberate sparse values.
  const changed = (name: string) =>
    data.has(name) && (!data.has('initial-' + name) || field(name) !== field('initial-' + name));
  const displayName = changed('displayName') ? field('displayName') : undefined;
  /* eslint-disable no-control-regex */
  const nativeWhitespace =
    /^[\u0009-\u000d\u001c-\u0020\u1680\u2000-\u2006\u2008-\u200a\u2028\u2029\u205f\u3000]+|[\u0009-\u000d\u001c-\u0020\u1680\u2000-\u2006\u2008-\u200a\u2028\u2029\u205f\u3000]+$/g;
  /* eslint-enable no-control-regex */
  const expectedName = displayName?.replace(nativeWhitespace, '');
  let links: ProfileLink[] | undefined;
  if (data.has('links')) {
    const submitted = parseProfileLinks(data.get('links'));
    if (submitted === null)
      return {
        ok: false,
        field: 'links',
        code: 'VALIDATION_FAILED',
        error: t('settings.profilePage.links.problem.invalid'),
      };
    const initial = data.has('initial-links')
      ? parseProfileLinks(data.get('initial-links'))
      : undefined;
    if (initial === null) return uncertain();
    if (initial === undefined || JSON.stringify(initial) !== JSON.stringify(submitted))
      links = submitted;
  }
  const initialYear = data.get('initial-showBirthYear');
  if (data.has('initial-showBirthYear') && initialYear !== 'true' && initialYear !== 'false')
    return uncertain();
  const showYear = data.get('showBirthYear') === 'on';
  const showYearChanged =
    data.has('showBirthYearShown') &&
    (!data.has('initial-showBirthYear') || String(showYear) !== data.get('initial-showBirthYear'));
  const patch = {
    ...(displayName === undefined ? {} : { displayName }),
    ...Object.fromEntries(
      (['bio', 'pronouns', 'locationText', 'workplace', 'education'] as const)
        .filter(changed)
        .map((key) => [key, field(key)]),
    ),
    ...(links === undefined
      ? data.has('links')
        ? {}
        : changed('websiteUrl')
          ? { websiteUrl: field('websiteUrl') }
          : {}
      : { links }),
    ...(showYearChanged ? { showBirthYear: showYear } : {}),
  };
  const writes = Object.keys(patch);
  let profileSaved = false;
  if (writes.length > 0) {
    let profileReceipt: ProfileViewWithLinks | undefined;
    let complete = false;
    try {
      profileReceipt = await api<ProfileViewWithLinks>('/api/v1/users/me/profile', {
        method: 'PATCH',
        body: patch,
        expectedStatus: 200,
        noRetry: true,
        rejectRedirect: true,
        onHeaders: (headers) => {
          complete =
            !headers.has('content-range') &&
            headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() === 'application/json';
        },
      });
    } catch (error) {
      const linkError = error instanceof ApiError ? firstLinkError(error) : undefined;
      if (linkError)
        return { ok: false, field: 'links', code: linkError.code, error: linkError.message };
      const nameCode = error instanceof ApiError ? error.fieldCode('displayName') : undefined;
      if (error instanceof ApiError && nameCode !== undefined) {
        const serverMessage = error.fieldMessage('displayName') ?? error.message;
        const key = Object.hasOwn(DISPLAY_NAME_CODES, nameCode)
          ? DISPLAY_NAME_CODES[nameCode as keyof typeof DISPLAY_NAME_CODES]
          : undefined;
        const max =
          key === 'settings.displayNameTooLong' ? (await getMetaConfig())?.displayNameMaxChars : 0;
        return {
          ok: false,
          field: 'displayName',
          code: nameCode,
          error: key && max !== undefined ? t(key, { max }) : serverMessage,
        };
      }
      if (
        error instanceof ApiError &&
        error.status >= 400 &&
        error.status < 500 &&
        error.status !== 408 &&
        error.code !== 'UNKNOWN'
      )
        return failure(error, t('settings.profilePage.saveFailed'));
      return uncertain();
    }
    if (
      !complete ||
      profileReceipt?.isSelf !== true ||
      profileReceipt.userId !== owner.userId ||
      profileReceipt.handle !== owner.handle ||
      (expectedName !== undefined &&
        (expectedName === '' || profileReceipt.displayName !== expectedName)) ||
      (['bio', 'pronouns', 'locationText', 'workplace', 'education'] as const).some(
        (key) => changed(key) && (profileReceipt?.[key] ?? '') !== field(key),
      ) ||
      (links !== undefined &&
        (!exactProfileLinks(profileReceipt.links, links) ||
          (profileReceipt.websiteUrl ?? '') !== (links[0]?.url ?? ''))) ||
      (writes.includes('websiteUrl') &&
        (profileReceipt.websiteUrl ?? '') !== field('websiteUrl')) ||
      (showYearChanged && profileReceipt.showBirthYear !== showYear)
    )
      return uncertain();
    profileSaved = true;
  }
  // Separate privacy write is permitted only after exact profile acknowledgement (if edited) and a fresh own scope.
  const birthdayVisibility = data.get('birthdayVisibility');
  const birthdayInitial = data.get('birthdayVisibilityInitial');
  if (typeof birthdayVisibility === 'string' && birthdayVisibility !== birthdayInitial) {
    const partial = (error: string, unconfirmed: boolean) => ({
      ok: false,
      field: 'birthday' as const,
      ...(profileSaved ? { profileSaved: true as const } : {}),
      ...(unconfirmed ? { code: 'PROFILE_SAVE_UNCONFIRMED' } : {}),
      error,
    });
    try {
      if (!(await verifyCurrentStepUpScope(userId, binding)).ok) {
        return partial(t('settings.profilePage.birthday.visibilityUnconfirmed'), true);
      }
      let complete = false;
      const receipt = await api<unknown>('/api/v1/privacy/settings', {
        method: 'PATCH',
        body: { changes: { [birthdayVisibilityKey]: birthdayVisibility } },
        expectedStatus: 200,
        noRetry: true,
        rejectRedirect: true,
        onHeaders: (headers) => {
          complete =
            !headers.has('content-range') &&
            headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() === 'application/json';
        },
      });
      if (!complete || !confirmsBirthdayVisibility(receipt, birthdayVisibility)) {
        return partial(t('settings.profilePage.birthday.visibilityUnconfirmed'), true);
      }
    } catch (error) {
      const native =
        error instanceof ApiError &&
        error.status >= 400 &&
        error.status < 500 &&
        error.status !== 408 &&
        error.code !== 'UNKNOWN';
      return partial(
        native ? error.message : t('settings.profilePage.birthday.visibilityUnconfirmed'),
        !native,
      );
    }
  }
  return { ok: true, saved: true };
}

function confirmsPrivacyChanges(
  response: unknown,
  requested: [string, string | boolean][],
): boolean {
  const catalogue = readPrivacyCatalogue(response);
  if (!catalogue) return false;
  return requested.every(([key, expected]) => {
    const kind =
      typeof expected === 'boolean'
        ? 'BOOLEAN'
        : key === 'privacy.content.default_post_audience'
          ? 'AUDIENCE'
          : 'LEVEL';
    const value = typeof expected === 'boolean' ? String(expected) : expected.trim().toUpperCase();
    const exact = catalogue.settings.find((entry) => entry.key === key);
    return exact?.kind === kind && exact.value === value && exact.explicit;
  });
}
/**
 * Applies a sparse privacy-settings update.
 *
 * <h2>Only changed keys are sent, and that is load-bearing</h2>
 * Every key included in the request becomes permanently **explicit** server-side, meaning it stops
 * following the product default forever. So submitting the whole form would mark all thirty settings
 * explicit the first time somebody toggled one, and silently opt them out of every future default
 * improvement — including ones that tighten privacy.
 *
 * The caller therefore diffs against what it rendered and sends only what moved. This is the single
 * most important detail on the settings screen and the easiest to get wrong.
 */
async function savePrivacySettings(
  changes: Record<string, string | boolean>,
): Promise<ActionResult> {
  const uncertain = async () => ({
    ok: false,
    code: 'PRIVACY_SAVE_UNCONFIRMED',
    error: (await getT())('privacySettings.saveUnconfirmed'),
  });
  if (!changes || typeof changes !== 'object' || Array.isArray(changes)) return uncertain();
  const requested = Object.entries(changes);
  if (requested.length === 0) return { ok: true };
  if (
    requested.length > 500 ||
    requested.some(
      ([key, value]) =>
        key.length > 150 ||
        !privacyKey.test(key) ||
        (typeof value !== 'boolean' &&
          (typeof value !== 'string' || !privacyEnum.test(value.trim().toUpperCase()))),
    )
  )
    return uncertain();
  let receipt: unknown;
  let complete = false;
  try {
    receipt = await api<unknown>('/api/v1/privacy/settings', {
      method: 'PATCH',
      body: { changes },
      expectedStatus: 200,
      noRetry: true,
      rejectRedirect: true,
      onHeaders: (headers) => {
        complete =
          !headers.has('content-range') &&
          headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() === 'application/json';
      },
    });
  } catch (error) {
    if (
      error instanceof ApiError &&
      error.status >= 400 &&
      error.status < 500 &&
      error.status !== 408 &&
      error.code !== 'UNKNOWN'
    )
      return failure(error, (await getT())('privacySettings.saveFailed'));
    return uncertain();
  }
  if (!complete || !confirmsPrivacyChanges(receipt, requested)) return uncertain();
  return { ok: true };
}
export async function updatePrivacySettings(
  userId: string,
  binding: string,
  changes: Record<string, string | boolean>,
): Promise<ActionResult> {
  const uncertain = async () => ({
    ok: false,
    code: 'PRIVACY_SAVE_UNCONFIRMED',
    error: (await getT())('privacySettings.saveUnconfirmed'),
  });
  if (
    changes &&
    typeof changes === 'object' &&
    !Array.isArray(changes) &&
    Object.keys(changes).length === 0
  )
    return { ok: true };
  if (!(await verifyCurrentStepUpScope(userId, binding)).ok) return uncertain();
  const result = await savePrivacySettings(changes);
  if (result.ok) {
    try {
      revalidatePath('/settings/privacy');
      // Privacy changes alter what the feed and profile may show, so both are stale now.
      revalidatePath('/feed');
    } catch {
      return uncertain();
    }
  }
  return result;
}

/** Onboarding leaves with a fresh document after acknowledgement, not a revalidated Flight tree. */
export async function applyOnboardingPrivacyPreset(
  userId: string,
  binding: string,
  changes: Record<string, string | boolean>,
): Promise<ActionResult> {
  if (!(await verifyCurrentStepUpScope(userId, binding)).ok)
    return {
      ok: false,
      code: 'PRIVACY_SAVE_UNCONFIRMED',
      error: (await getT())('privacySettings.saveUnconfirmed'),
    };
  return savePrivacySettings(changes);
}

/** Requests a full data export. The archive is built by a worker, so this returns immediately. */
export async function requestDataExport(): Promise<ActionResult> {
  try {
    await api<unknown>('/api/v1/users/me/export', { method: 'POST' });
  } catch (error) {
    return failure(error, (await getT())('accountData.exportStartFailed'));
  }

  revalidatePath('/settings/account');
  return { ok: true };
}

/**
 * Sets or removes the avatar or cover. `mediaAssetId` is an upload the caller just completed; the API
 * refuses another account's asset, so an id alone cannot put somebody else's photo on this profile.
 */
const profileImageUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const imageReview = { ok: false, code: 'PROFILE_MEDIA_REVIEW' } as const;
type ImageReceipt = { assetId: string | null; image: ImageLike | null };
function readImageAssociation(
  value: unknown,
  slot: 'avatar' | 'cover',
  userId: string,
): ImageReceipt | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as ProfileView;
  if (
    row.isSelf !== true ||
    row.userId !== userId ||
    typeof row.handle !== 'string' ||
    !row.handle.trim()
  )
    return null;
  const id = slot === 'avatar' ? row.avatarMediaId : row.coverMediaId;
  const media = slot === 'avatar' ? row.avatar : row.cover;
  if (id == null) return media == null ? { assetId: null, image: null } : null;
  if (!profileImageUuid.test(id)) return null;
  if (media != null && (typeof media !== 'object' || Array.isArray(media) || media.id !== id))
    return null;
  return { assetId: id, image: media ?? null };
}
function imageJson(headers: Headers): boolean {
  const media = headers.get('content-type');
  return (
    !headers.has('content-range') &&
    media !== null &&
    !media.includes(',') &&
    media.split(';', 1)[0]?.trim().toLowerCase() === 'application/json'
  );
}
async function readOwnImage(
  slot: 'avatar' | 'cover',
  userId: string,
): Promise<ImageReceipt | null> {
  let whole = false;
  const profile = await api<unknown>('/api/v1/users/me', {
    expectedStatus: 200,
    noRetry: true,
    rejectRedirect: true,
    boundedJsonBytes: 65536,
    onHeaders: (headers) => {
      whole = imageJson(headers);
    },
  });
  return whole ? readImageAssociation(profile, slot, userId) : null;
}
/** Mutate only the exact rendered own image slot. A native association and its current own
 * readback are independent of processing readiness; an ambiguous result never triggers replay. */
export async function updateProfileImage(
  slot: 'avatar' | 'cover',
  mediaAssetId: string | null,
  userId: string,
  binding: string,
  expectedMediaId: string | null,
): Promise<ActionResult & { association?: ImageReceipt }> {
  if (
    (slot !== 'avatar' && slot !== 'cover') ||
    (mediaAssetId !== null &&
      (typeof mediaAssetId !== 'string' || !profileImageUuid.test(mediaAssetId))) ||
    (expectedMediaId !== null &&
      (typeof expectedMediaId !== 'string' || !profileImageUuid.test(expectedMediaId))) ||
    mediaAssetId === expectedMediaId
  )
    return imageReview;
  try {
    if (!(await verifyCurrentStepUpScope(userId, binding)).ok) return imageReview;
    const current = await readOwnImage(slot, userId);
    if (current?.assetId !== expectedMediaId) return imageReview;
    const body =
      slot === 'avatar'
        ? mediaAssetId
          ? { avatarMediaId: mediaAssetId }
          : { clearAvatar: true }
        : mediaAssetId
          ? { coverMediaId: mediaAssetId }
          : { clearCover: true };
    let whole = false;
    const receipt = await api<unknown>('/api/v1/users/me/profile', {
      method: 'PATCH',
      body,
      expectedStatus: 200,
      noRetry: true,
      rejectRedirect: true,
      boundedJsonBytes: 65536,
      onHeaders: (headers) => {
        whole = imageJson(headers);
      },
    });
    const association = whole ? readImageAssociation(receipt, slot, userId) : null;
    if (association?.assetId !== mediaAssetId) return imageReview;
  } catch (error) {
    if (
      error instanceof ApiError &&
      error.status >= 400 &&
      error.status < 500 &&
      ![401, 403, 408, 409].includes(error.status) &&
      error.code !== 'UNKNOWN'
    )
      return failure(error, (await getT())('settings.profilePage.photoFailed'));
    return imageReview;
  }
  const stored = await readOwnImage(slot, userId).catch(() => null);
  if (stored?.assetId !== mediaAssetId) return imageReview;
  return { ok: true, association: stored };
}
