'use server';

import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import type { ProfileLink, ProfileView } from '@/lib/types';
import { getMetaConfig } from '@/lib/meta';
import { getT } from '@/i18n/server';
import type { MessageKey } from '@/i18n/translate';
import type { ActionResult } from '../actions';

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

/** The links JSON the editor submits, or undefined when the form did not carry it or it is malformed. */
function parseLinks(raw: FormDataEntryValue | null): ProfileLink[] | undefined {
  if (typeof raw !== 'string') return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return undefined;
    return parsed
      .filter(
        (item): item is { url: unknown; label?: unknown } =>
          typeof item === 'object' && item !== null && 'url' in item,
      )
      .map((item) => ({
        url: typeof item.url === 'string' ? item.url : '',
        ...(typeof item.label === 'string' && item.label !== '' ? { label: item.label } : {}),
      }));
  } catch {
    return undefined;
  }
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

function invalidateProfileViews(data: FormData) {
  revalidatePath('/settings/profile');
  // The profile page renders these fields, so it has to be invalidated too. Keyed by handle because
  // that is how the route is addressed.
  const handle = data.get('handle');
  if (typeof handle === 'string' && handle !== '') {
    revalidatePath(`/u/${handle}`);
  }
  // Every surface shows the display name — the shell, post bylines — so the whole layout is stale.
  if (data.has('displayName')) {
    revalidatePath('/', 'layout');
  }
}

const birthdayVisibilityKey = 'privacy.profile.birthday_visibility';

function confirmsBirthdayVisibility(response: unknown, expected: string): boolean {
  if (
    !response ||
    typeof response !== 'object' ||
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
  const field = (name: string): string => {
    const value = data.get(name);
    return typeof value === 'string' ? value.trim() : '';
  };

  const displayName = data.has('displayName') ? field('displayName') : undefined;
  // Native DisplayNames.normalise uses Java String.strip after the web form's trim.
  // Match its edge whitespace without folding or otherwise changing the submitted name.
  /* eslint-disable no-control-regex */
  const nativeWhitespace =
    /^[\u0009-\u000d\u001c-\u0020\u1680\u2000-\u2006\u2008-\u200a\u2028\u2029\u205f\u3000]+|[\u0009-\u000d\u001c-\u0020\u1680\u2000-\u2006\u2008-\u200a\u2028\u2029\u205f\u3000]+$/g;
  /* eslint-enable no-control-regex */
  const expectedName = displayName?.replace(nativeWhitespace, '');

  // The links editor submits one JSON field (V1074); when it is present the list replaces the old single website.
  const links = parseLinks(data.get('links'));

  let profileReceipt: ProfileView | undefined;
  try {
    profileReceipt = await api<ProfileView>('/api/v1/users/me/profile', {
      method: 'PATCH',
      body: {
        ...(displayName === undefined ? {} : { displayName }),
        ...(data.has('bio') ? { bio: field('bio') } : {}),
        ...(data.has('pronouns') ? { pronouns: field('pronouns') } : {}),
        ...(data.has('locationText') ? { locationText: field('locationText') } : {}),
        ...(links ? { links } : data.has('websiteUrl') ? { websiteUrl: field('websiteUrl') } : {}),
        ...(data.has('workplace') ? { workplace: field('workplace') } : {}),
        ...(data.has('education') ? { education: field('education') } : {}),
        ...(data.has('showBirthYearShown')
          ? { showBirthYear: data.get('showBirthYear') === 'on' }
          : {}),
      },
    });
  } catch (error) {
    const linkError = error instanceof ApiError ? firstLinkError(error) : undefined;
    if (linkError) {
      return { ok: false, field: 'links', code: linkError.code, error: linkError.message };
    }
    const nameCode = error instanceof ApiError ? error.fieldCode('displayName') : undefined;
    if (error instanceof ApiError && nameCode !== undefined) {
      const serverMessage = error.fieldMessage('displayName') ?? error.message;
      const key = Object.hasOwn(DISPLAY_NAME_CODES, nameCode)
        ? DISPLAY_NAME_CODES[nameCode as keyof typeof DISPLAY_NAME_CODES]
        : undefined;
      // TOO_LONG names the limit; without it from /meta/config the server's own sentence is the honest one.
      const max =
        key === 'settings.displayNameTooLong' ? (await getMetaConfig())?.displayNameMaxChars : 0;
      return {
        ok: false,
        field: 'displayName',
        code: nameCode,
        // Our own copy for the codes we know; the server's message for one we do not.
        error: key && max !== undefined ? (await getT())(key, { max }) : serverMessage,
      };
    }
    return failure(error, (await getT())('settings.profilePage.saveFailed'));
  }

  // A 2xx proxy response without a usable native self view cannot establish
  // whether the profile committed. Do not start a second write or claim Saved.
  const expectedHandle = data.get('handle');
  if (
    profileReceipt?.isSelf !== true ||
    typeof profileReceipt.userId !== 'string' ||
    !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(profileReceipt.userId) ||
    typeof profileReceipt.handle !== 'string' ||
    profileReceipt.handle.trim() === '' ||
    (expectedName !== undefined &&
      (expectedName === '' || profileReceipt.displayName !== expectedName)) ||
    (['bio', 'pronouns', 'locationText', 'workplace', 'education'] as const).some(
      (key) => data.has(key) && (profileReceipt[key] ?? '') !== field(key),
    ) ||
    (typeof expectedHandle === 'string' &&
      expectedHandle !== '' &&
      profileReceipt.handle !== expectedHandle)
  ) {
    return { ok: false, error: (await getT())('settings.profilePage.saveUnconfirmed') };
  }

  // Who can see the birthday is a privacy setting, saved separately and only when it moved: sending it unchanged
  // would mark it explicit and opt it out of any future default (see updatePrivacySettings).
  const birthdayVisibility = data.get('birthdayVisibility');
  const birthdayInitial = data.get('birthdayVisibilityInitial');
  if (typeof birthdayVisibility === 'string' && birthdayVisibility !== birthdayInitial) {
    let receipt: unknown;
    try {
      receipt = await api<unknown>('/api/v1/privacy/settings', {
        method: 'PATCH',
        body: { changes: { [birthdayVisibilityKey]: birthdayVisibility } },
      });
    } catch (error) {
      // The profile write and privacy write are separate transactions. Refresh the committed
      // profile surfaces even though this second setting could not be confirmed.
      invalidateProfileViews(data);
      const message = error instanceof ApiError ? error.message : undefined;
      return {
        ok: false,
        field: 'birthday',
        profileSaved: true,
        error: message ?? (await getT())('privacySettings.saveFailed'),
      };
    }
    revalidatePath('/settings/privacy');
    // The native PATCH returns its own settings snapshot. Neither a bodyless
    // success nor an inherited/default value proves the requested change.
    if (!confirmsBirthdayVisibility(receipt, birthdayVisibility)) {
      invalidateProfileViews(data);
      return {
        ok: false,
        field: 'birthday',
        profileSaved: true,
        error: (await getT())('settings.profilePage.birthday.visibilityUnconfirmed'),
      };
    }
  }

  invalidateProfileViews(data);
  return { ok: true, saved: true };
}

function confirmsPrivacyChanges(
  response: unknown,
  requested: [string, string | boolean][],
): boolean {
  if (
    !response ||
    typeof response !== 'object' ||
    !('minor' in response) ||
    typeof response.minor !== 'boolean' ||
    !('settings' in response) ||
    !Array.isArray(response.settings)
  ) {
    return false;
  }

  const entries: unknown[] = response.settings;
  return requested.every(([key, expected]) => {
    if (typeof expected !== 'string' && typeof expected !== 'boolean') return false;
    // The native catalogue has one AUDIENCE setting. Other enum-valued
    // settings are standing LEVEL rules, including similarly named levels.
    const kind =
      typeof expected === 'boolean'
        ? 'BOOLEAN'
        : key === 'privacy.content.default_post_audience'
          ? 'AUDIENCE'
          : 'LEVEL';
    const value = typeof expected === 'boolean' ? String(expected) : expected.trim().toUpperCase();
    const exact = entries.filter(
      (entry): entry is Record<string, unknown> =>
        entry !== null && typeof entry === 'object' && 'key' in entry && entry.key === key,
    );
    return (
      exact.length === 1 &&
      exact[0]?.kind === kind &&
      exact[0].value === value &&
      exact[0].explicit === true
    );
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
  const requested = Object.entries(changes);
  if (requested.length === 0) {
    return { ok: true };
  }

  let receipt: unknown;
  try {
    receipt = await api<unknown>('/api/v1/privacy/settings', {
      method: 'PATCH',
      body: { changes },
      expectedStatus: 200,
    });
  } catch (error) {
    if (
      error instanceof ApiError &&
      error.status >= 400 &&
      error.status < 500 &&
      error.status !== 408
    ) {
      return failure(error, (await getT())('privacySettings.saveFailed'));
    }
    // An unexpected status or unreadable response cannot tell us whether
    // the mutation committed. Leave recovery to the user, not a replay.
    return { ok: false, error: (await getT())('privacySettings.saveUnconfirmed') };
  }

  if (!confirmsPrivacyChanges(receipt, requested)) {
    return { ok: false, error: (await getT())('privacySettings.saveUnconfirmed') };
  }
  return { ok: true };
}

export async function updatePrivacySettings(
  changes: Record<string, string | boolean>,
): Promise<ActionResult> {
  const result = await savePrivacySettings(changes);
  if (result.ok && Object.keys(changes).length > 0) {
    revalidatePath('/settings/privacy');
    // Privacy changes alter what the feed and profile may show, so both are stale now.
    revalidatePath('/feed');
  }
  return result;
}

/** Onboarding leaves with a fresh document after acknowledgement, not a revalidated Flight tree. */
export async function applyOnboardingPrivacyPreset(
  changes: Record<string, string | boolean>,
): Promise<ActionResult> {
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
