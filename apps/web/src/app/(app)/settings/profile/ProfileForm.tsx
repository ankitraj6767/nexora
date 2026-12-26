'use client';

import { useActionState, useEffect, useRef, useState } from 'react';
import { useFormStatus } from 'react-dom';
import Link from 'next/link';
import { useT } from '@/i18n/client';
import type { MessageKey } from '@/i18n/translate';
import type { ProfileLink } from '@/lib/types';
import { updateProfile, type ProfileActionResult } from '../settings-actions';
import { ProfileLinksEditor, linksSubmittable } from './ProfileLinksEditor';
import { linksToSave } from '@/lib/profile-links';
import { verifyCurrentStepUpScope } from '../security/step-up-actions';

/**
 * The profile edit form.
 *
 * <h2>What is editable, and what is not</h2>
 * The fields of `PATCH /users/me/profile`: display name, bio, pronouns, location, links (up to five, which
 * replaced the single website in V1074 — the first link is what older clients show as the website), workplace,
 * education, and whether a visible birthday shows the year. Who can see the birthday is a privacy setting and is
 * saved through `PATCH /privacy/settings`, only when it changed; a minor sees it locked, because the server forces
 * it. The separate HandleEditor changes the handle through its own authenticated endpoint.
 *
 * The display name is required (the server has no "clear" for it) and is a controlled input, so a refused
 * name stays in the box beside its error instead of being reset by the form action. Its limit is in code
 * points and comes from `/meta/config`; `maxLength` counts UTF-16 units, so it is only set to the server's
 * 200-unit backstop and the real limit is stated in the hint.
 *
 * Avatar and cover are edited separately by ProfileImages using their own upload receipts.
 *
 * <h2>Max lengths mirror the server</h2>
 * Each `maxLength` matches the `@Size` on the request record, so the field stops accepting input at the
 * same point the server would reject it. The server still validates; this only avoids a round trip to
 * learn you are two characters over.
 */

const FIELDS = [
  {
    name: 'bio',
    label: 'settings.profilePage.field.bio.label',
    max: 300,
    multiline: true,
    hint: 'settings.profilePage.field.bio.hint',
  },
  {
    name: 'pronouns',
    label: 'settings.profilePage.field.pronouns.label',
    max: 40,
    multiline: false,
    hint: 'settings.profilePage.field.pronouns.hint',
  },
  {
    name: 'locationText',
    label: 'settings.profilePage.field.locationText.label',
    max: 120,
    multiline: false,
    hint: 'settings.profilePage.field.locationText.hint',
  },
  {
    name: 'workplace',
    label: 'settings.profilePage.field.workplace.label',
    max: 120,
    multiline: false,
    hint: null,
  },
  {
    name: 'education',
    label: 'settings.profilePage.field.education.label',
    max: 120,
    multiline: false,
    hint: null,
  },
] as const satisfies readonly {
  name: string;
  label: MessageKey;
  max: number;
  multiline: boolean;
  hint: MessageKey | null;
}[];

function ProfileSaveControls({
  handle,
  ready,
  blocked,
  checking,
  canRefresh,
}: {
  handle: string;
  ready: boolean;
  blocked: boolean;
  checking: boolean;
  canRefresh: boolean;
}) {
  const t = useT();
  const { pending } = useFormStatus();
  return (
    <>
      <div className="flex items-center gap-8">
        <button
          type="submit"
          className="nx-btn-primary px-20"
          disabled={!ready || pending || blocked || checking}
        >
          <span aria-live="polite">
            {pending || checking ? t('common.saving') : t('privacySettings.saveChanges')}
          </span>
        </button>
        {handle ? (
          // A deliberate full document read refreshes the shell and current own public profile.
          <a href={`/u/${encodeURIComponent(handle)}`} className="nx-btn-secondary">
            {t('notifications.viewProfile')}
          </a>
        ) : null}
      </div>
      {(blocked || canRefresh) && !checking && !pending ? (
        <button type="button" className="nx-btn-secondary" onClick={() => window.location.reload()}>
          {t('settings.profilePage.reloadProfile')}
        </button>
      ) : null}
      <a
        href="/settings/profile"
        target="_blank"
        rel="noopener noreferrer"
        className="nx-focusable inline-block rounded-sm text-sm underline"
      >
        {t('settings.profilePage.checkSavedProfile')}
      </a>
    </>
  );
}

const BIRTHDAY_LEVELS = [
  { value: 'EVERYONE', label: 'privacySettings.level.EVERYONE' },
  { value: 'FOLLOWERS', label: 'privacySettings.level.FOLLOWERS' },
  { value: 'FRIENDS_OF_FRIENDS', label: 'privacySettings.level.FRIENDS_OF_FRIENDS' },
  { value: 'FRIENDS', label: 'privacySettings.level.FRIENDS' },
  { value: 'CLOSE_FRIENDS', label: 'privacySettings.level.CLOSE_FRIENDS' },
  { value: 'NO_ONE', label: 'privacySettings.level.NO_ONE' },
] as const satisfies readonly { value: string; label: MessageKey }[];

export function ProfileForm(props: {
  userId: string;
  binding: string;
  handle: string;
  displayName: string;
  /** `MetaConfig.displayNameMaxChars`, in code points; absent when the config could not be read. */
  displayNameMax?: number;
  bio: string;
  pronouns: string;
  locationText: string;
  /** The profile's links in order (V1074); the first is what older clients see as the website. */
  links: ProfileLink[];
  workplace: string;
  education: string;
  /** The owner's birthday, formatted; absent when the account has no date of birth. */
  birthdayText?: string;
  /** `privacy.profile.birthday_visibility`; absent when the privacy settings could not be read. */
  birthdayVisibility?: string;
  /** A 13–17 account: the birthday is only ever visible to its owner, and the control is locked. */
  minor: boolean;
  showBirthYear: boolean;
}) {
  const t = useT();
  const [ready, setReady] = useState(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    setReady(true);
    return () => {
      mounted.current = false;
    };
  }, []);
  const [state, formAction] = useActionState<ProfileActionResult, FormData>(updateProfile, {
    ok: true,
  });
  const [displayName, setDisplayName] = useState(props.displayName);
  const [links, setLinks] = useState<ProfileLink[]>(props.links);
  type AboutField = (typeof FIELDS)[number]['name'];
  type About = Record<AboutField, string>;
  const [about, setAbout] = useState<About>(
    () => Object.fromEntries(FIELDS.map((field) => [field.name, props[field.name]])) as About,
  );
  const [birthdayVisibility, setBirthdayVisibility] = useState(props.birthdayVisibility);
  const [showBirthYear, setShowBirthYear] = useState(props.showBirthYear);
  type Snapshot = {
    displayName: string;
    about: About;
    links: ProfileLink[];
    birthdayVisibility?: string;
    showBirthYear: boolean;
  };
  const [baseline, setBaseline] = useState<Snapshot>(() => ({
    displayName: props.displayName,
    about: Object.fromEntries(FIELDS.map((field) => [field.name, props[field.name]])) as About,
    links: linksToSave(props.links),
    birthdayVisibility: props.birthdayVisibility,
    showBirthYear: props.showBirthYear,
  }));
  const submitted = useRef<Snapshot | null>(null);
  const locked = useRef(false);
  const [blocked, setBlocked] = useState(false);
  const [checking, setChecking] = useState(false);
  const [verifiedSaved, setVerifiedSaved] = useState(false);
  const [verifiedPartial, setVerifiedPartial] = useState(false);
  useEffect(() => {
    const sent = submitted.current;
    if (!sent) return;
    let current = true;
    const retire = () => {
      if (current) {
        setBlocked(true);
        locked.current = true;
      }
    };
    const ambiguous = state.code === 'PROFILE_SAVE_UNCONFIRMED';
    if (!state.saved && !state.profileSaved) {
      if (ambiguous) retire();
      else locked.current = false;
      setChecking(false);
      submitted.current = null;
      return;
    }
    void (async () => {
      try {
        const own = await verifyCurrentStepUpScope(props.userId, props.binding);
        if (!current) return;
        if (!own.ok) {
          retire();
          return;
        }
        setBaseline((previous) =>
          state.saved ? sent : { ...sent, birthdayVisibility: previous.birthdayVisibility },
        );
        setVerifiedSaved(state.saved === true);
        setVerifiedPartial(state.profileSaved === true);
        if (ambiguous) retire();
        else locked.current = false;
      } catch {
        retire();
      } finally {
        if (current) {
          submitted.current = null;
          setChecking(false);
        }
      }
    })();
    return () => {
      current = false;
    };
  }, [state, props.userId, props.binding]);
  const snapshot = (): Snapshot => ({
    displayName,
    about: { ...about },
    links: linksToSave(links),
    birthdayVisibility,
    showBirthYear,
  });
  const dirty =
    displayName.trim() !== baseline.displayName.trim() ||
    FIELDS.some((field) => about[field.name].trim() !== baseline.about[field.name].trim()) ||
    JSON.stringify(linksToSave(links)) !== JSON.stringify(baseline.links) ||
    birthdayVisibility !== baseline.birthdayVisibility ||
    showBirthYear !== baseline.showBirthYear;
  const nameError = state.field === 'displayName' ? state.error : undefined;
  const linksError = state.field === 'links' ? state.error : undefined;
  const birthdayError = state.field === 'birthday' ? state.error : undefined;
  const fieldError = nameError ?? linksError ?? birthdayError;

  return (
    <form
      action={formAction}
      className="space-y-16"
      onSubmit={(event) => {
        // The rows' problems are already shown beside them; submitting would only get the same answer back.
        if (
          !mounted.current ||
          locked.current ||
          blocked ||
          (!linksSubmittable(links) &&
            JSON.stringify(linksToSave(links)) !== JSON.stringify(baseline.links))
        ) {
          event.preventDefault();
          return;
        }
        locked.current = true;
        setChecking(true);
        submitted.current = snapshot();
        setVerifiedSaved(false);
        setVerifiedPartial(false);
      }}
    >
      {/* Carried so the action can invalidate the public profile route, which is keyed by handle. */}
      <input type="hidden" name="handle" value={props.handle} />
      <input type="hidden" name="expectedProfileUserId" value={props.userId} />
      <input type="hidden" name="expectedProfileBinding" value={props.binding} />
      <input type="hidden" name="initial-displayName" value={baseline.displayName} />
      <input type="hidden" name="initial-links" value={JSON.stringify(baseline.links)} />
      {FIELDS.map((field) => (
        <input
          key={field.name}
          type="hidden"
          name={'initial-' + field.name}
          value={baseline.about[field.name]}
        />
      ))}

      {/* Disable every native editable control until React owns its value, including nested link rows.
          Hidden baseline fields stay outside the gate; the gate is open before ordinary form submission. */}
      <fieldset className="min-w-0 space-y-16" disabled={!ready}>
        <legend className="sr-only">{t('settings.profile')}</legend>
        <div className="nx-card p-16">
          <h2 className="text-base font-semibold">{t('settings.profilePage.identity')}</h2>
          <div className="mt-12">
            <label htmlFor="displayName" className="nx-label">
              {t('settings.displayName')}
            </label>
            <input
              id="displayName"
              name="displayName"
              type="text"
              value={displayName}
              onChange={(event) => setDisplayName(event.target.value)}
              required
              maxLength={200}
              autoComplete="name"
              className="nx-input"
              aria-invalid={nameError ? true : undefined}
              aria-describedby={
                nameError ? 'displayName-hint displayName-error' : 'displayName-hint'
              }
            />
            <p id="displayName-hint" className="mt-4 text-xs text-text-muted">
              {props.displayNameMax
                ? t('settings.displayNameHintMax', { max: props.displayNameMax })
                : t('settings.displayNameHint')}
            </p>
            {nameError ? (
              <p id="displayName-error" role="alert" className="mt-4 text-xs text-danger">
                {nameError}
              </p>
            ) : null}
          </div>
          <dl className="mt-12">
            <dt className="text-xs text-text-muted">{t('settings.handle')}</dt>
            <dd className="text-sm text-text">@{props.handle}</dd>
          </dl>
        </div>

        <div className="nx-card space-y-16 p-16">
          <h2 className="text-base font-semibold">{t('settings.profilePage.about')}</h2>

          {FIELDS.map((field) => (
            <div key={field.name}>
              <label htmlFor={field.name} className="nx-label">
                {t(field.label)}
              </label>
              {field.multiline ? (
                <textarea
                  id={field.name}
                  name={field.name}
                  value={about[field.name]}
                  onChange={(event) =>
                    setAbout((previous) => ({ ...previous, [field.name]: event.target.value }))
                  }
                  rows={3}
                  maxLength={field.max}
                  className="nx-input resize-y"
                  aria-describedby={field.hint ? `${field.name}-hint` : undefined}
                />
              ) : (
                <input
                  id={field.name}
                  name={field.name}
                  type="text"
                  value={about[field.name]}
                  onChange={(event) =>
                    setAbout((previous) => ({ ...previous, [field.name]: event.target.value }))
                  }
                  maxLength={field.max}
                  className="nx-input"
                  aria-describedby={field.hint ? `${field.name}-hint` : undefined}
                />
              )}
              {field.hint ? (
                <p id={`${field.name}-hint`} className="mt-4 text-xs text-text-muted">
                  {t(field.hint)}
                </p>
              ) : null}
            </div>
          ))}

          <ProfileLinksEditor links={links} onChange={setLinks} serverError={linksError} />

          <p className="text-xs text-text-subtle">{t('settings.profilePage.clearNote')}</p>
        </div>

        <div className="nx-card space-y-12 p-16">
          <h2 className="text-base font-semibold">{t('settings.profilePage.birthday.title')}</h2>
          <p className="text-sm text-text">
            {props.birthdayText
              ? t('settings.profilePage.birthday.date', { date: props.birthdayText })
              : t('settings.profilePage.birthday.notRecorded')}
          </p>
          <p className="text-xs text-text-muted">{t('settings.profilePage.birthday.fixed')}</p>

          {props.minor ? (
            <p className="text-sm text-text-muted">
              {t('settings.profilePage.birthday.minorLocked')}
            </p>
          ) : props.birthdayVisibility === undefined ? (
            <p className="text-sm text-text-muted">
              {t('settings.profilePage.birthday.unavailable')}{' '}
              <Link
                href="/settings/privacy"
                className="nx-focusable rounded-sm text-accent-text underline"
              >
                {t('settings.privacy')}
              </Link>
            </p>
          ) : (
            <>
              <input
                type="hidden"
                name="birthdayVisibilityInitial"
                value={baseline.birthdayVisibility ?? ''}
              />
              <div>
                <label htmlFor="birthdayVisibility" className="nx-label">
                  {t('settings.profilePage.birthday.visibility')}
                </label>
                <select
                  id="birthdayVisibility"
                  name="birthdayVisibility"
                  className="nx-input"
                  value={birthdayVisibility}
                  onChange={(event) => setBirthdayVisibility(event.target.value)}
                  aria-describedby="birthdayVisibility-hint"
                >
                  {!BIRTHDAY_LEVELS.some((level) => level.value === props.birthdayVisibility) ? (
                    <option value={props.birthdayVisibility}>{props.birthdayVisibility}</option>
                  ) : null}
                  {BIRTHDAY_LEVELS.map((level) => (
                    <option key={level.value} value={level.value}>
                      {t(level.label)}
                    </option>
                  ))}
                </select>
                <p id="birthdayVisibility-hint" className="mt-4 text-xs text-text-muted">
                  {t('settings.profilePage.birthday.visibilityHelp')}
                </p>
              </div>
              <div className="flex items-center gap-12">
                {/* Carried so the action knows the form rendered the checkbox; an unchecked box submits nothing. */}
                <input type="hidden" name="showBirthYearShown" value="1" />
                <input
                  type="hidden"
                  name="initial-showBirthYear"
                  value={String(baseline.showBirthYear)}
                />
                <input
                  id="showBirthYear"
                  name="showBirthYear"
                  type="checkbox"
                  checked={showBirthYear}
                  onChange={(event) => setShowBirthYear(event.target.checked)}
                  className="nx-focusable size-20 shrink-0"
                />
                <label htmlFor="showBirthYear" className="text-sm text-text">
                  {t('settings.profilePage.birthday.showYear')}
                </label>
              </div>
            </>
          )}
          {verifiedPartial ? (
            <p role="status" className="text-sm text-text">
              {t('settings.profilePage.birthday.partialSave')}
            </p>
          ) : null}
          {birthdayError ? (
            <p role="alert" className="text-xs text-danger">
              {birthdayError}
            </p>
          ) : null}
        </div>
      </fieldset>

      {state.error && !fieldError ? (
        <p role="alert" className="text-sm text-danger">
          {state.error}
        </p>
      ) : null}

      {blocked && !state.error ? (
        <p role="alert" className="text-sm text-danger">
          {t('settings.profilePage.saveUnconfirmed')}
        </p>
      ) : null}
      {verifiedSaved && !dirty ? (
        // Only after a confirmed save — the initial state is not one. Announced rather than only seen.
        <p aria-live="polite" className="text-sm text-success">
          {t('common.saved')}
        </p>
      ) : null}

      <ProfileSaveControls
        handle={props.handle}
        ready={ready}
        blocked={blocked}
        checking={checking}
        canRefresh={verifiedSaved && !dirty}
      />
    </form>
  );
}
