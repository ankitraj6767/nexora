'use server';

import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import type { ProfileLink, ProfileView, ProfileViewWithLinks } from '@/lib/types';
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

function invalidateProfileViews(handle: string, displayNameChanged: boolean) {
  revalidatePath('/settings/profile');
  // The profile page renders these fields, so it has to be invalidated too. Keyed by handle because
  // that is how the route is addressed.
  if (handle !== '') {
    revalidatePath(`/u/${encodeURIComponent(handle)}`);
  }
  // Every surface shows the display name — the shell, post bylines — so the whole layout is stale.
  if (displayNameChanged) {
    revalidatePath('/', 'layout');
  }
}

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
  return saveOwnedProfile(data, true);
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
  return saveOwnedProfile(data, false);
}

async function saveOwnedProfile(
  data: FormData,
  invalidateViews: boolean,
): Promise<ProfileActionResult> {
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
  let birthdaySaved = false;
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
    const invalidate = () => {
      if (invalidateViews && profileSaved)
        invalidateProfileViews(owner.handle, displayName !== undefined);
    };
    try {
      if (!(await verifyCurrentStepUpScope(userId, binding)).ok) {
        invalidate();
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
      if (invalidateViews) revalidatePath('/settings/privacy');
      if (!complete || !confirmsBirthdayVisibility(receipt, birthdayVisibility)) {
        invalidate();
        return partial(t('settings.profilePage.birthday.visibilityUnconfirmed'), true);
      }
      birthdaySaved = true;
    } catch (error) {
      try {
        invalidate();
      } catch {
        /* Already uncertain, never replay the confirmed profile write. */
      }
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
  try {
    if (invalidateViews && (profileSaved || birthdaySaved))
      invalidateProfileViews(owner.handle, displayName !== undefined);
  } catch {
    return uncertain();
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
export async function updateProfileImage(
  slot: 'avatar' | 'cover',
  mediaAssetId: string | null,
  expectedUserId?: string,
): Promise<ActionResult> {
  const body =
    slot === 'avatar'
      ? mediaAssetId
        ? { avatarMediaId: mediaAssetId }
        : { clearAvatar: true }
      : mediaAssetId
        ? { coverMediaId: mediaAssetId }
        : { clearCover: true };
  let receipt: ProfileView | null | undefined;
  try {
    receipt = await api<ProfileView>('/api/v1/users/me/profile', {
      method: 'PATCH',
      body,
      expectedStatus: 200,
    });
  } catch (error) {
    if (
      error instanceof ApiError &&
      error.status >= 400 &&
      error.status < 500 &&
      error.status !== 408
    ) {
      return failure(error, (await getT())('settings.profilePage.photoFailed'));
    }
    return { ok: false, error: (await getT())('settings.profilePage.saveUnconfirmed') };
  }

  const id = slot === 'avatar' ? receipt?.avatarMediaId : receipt?.coverMediaId;
  const media = slot === 'avatar' ? receipt?.avatar : receipt?.cover;
  // Jackson omits null image fields when a slot is cleared. Association and processing
  // are separate: for an attachment, use the stored ID rather than readiness of renditions.
  if (
    receipt?.isSelf !== true ||
    typeof receipt.userId !== 'string' ||
    !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(receipt.userId) ||
    typeof receipt.handle !== 'string' ||
    receipt.handle.trim() === '' ||
    (expectedUserId !== undefined && receipt.userId !== expectedUserId) ||
    (mediaAssetId === null ? id != null || media != null : id !== mediaAssetId)
  ) {
    return { ok: false, error: (await getT())('settings.profilePage.saveUnconfirmed') };
  }

  revalidatePath('/settings/profile');
  revalidatePath('/', 'layout');
  return { ok: true };
}
