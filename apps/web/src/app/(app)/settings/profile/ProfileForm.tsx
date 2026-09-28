'use client';

import { useActionState, useState } from 'react';
import { useFormStatus } from 'react-dom';
import Link from 'next/link';
import { useT } from '@/i18n/client';
import type { MessageKey } from '@/i18n/translate';
import { updateProfile, type ProfileActionResult } from '../settings-actions';

/**
 * The profile edit form.
 *
 * <h2>What is editable, and what is not</h2>
 * Seven fields, matching `PATCH /users/me/profile`: display name, bio, pronouns, location, website,
 * workplace, education. The handle is shown read-only because that endpoint does not accept it — the
 * handle has a reservation and confusable-skeleton check behind it, and changing one needs handle history
 * so old links keep working.
 *
 * The display name is required (the server has no "clear" for it) and is a controlled input, so a refused
 * name stays in the box beside its error instead of being reset by the form action. Its limit is in code
 * points and comes from `/meta/config`; `maxLength` counts UTF-16 units, so it is only set to the server's
 * 200-unit backstop and the real limit is stated in the hint.
 *
 * Avatar and cover are absent for a harder reason: `ProfileEntity` has the columns and there is no write
 * path to them at all. An upload control here would need an avatar rendition endpoint that does not
 * exist, so the field is not offered rather than offered and broken.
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
    name: 'websiteUrl',
    label: 'settings.profilePage.field.websiteUrl.label',
    max: 500,
    multiline: false,
    hint: 'settings.profilePage.field.websiteUrl.hint',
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

function SaveButton() {
  const t = useT();
  const { pending } = useFormStatus();
  return (
    <button type="submit" className="nx-btn-primary px-20" disabled={pending}>
      <span aria-live="polite">
        {pending ? t('common.saving') : t('privacySettings.saveChanges')}
      </span>
    </button>
  );
}

export function ProfileForm(props: {
  handle: string;
  displayName: string;
  /** `MetaConfig.displayNameMaxChars`, in code points; absent when the config could not be read. */
  displayNameMax?: number;
  bio: string;
  pronouns: string;
  locationText: string;
  websiteUrl: string;
  workplace: string;
  education: string;
}) {
  const t = useT();
  const [state, formAction] = useActionState<ProfileActionResult, FormData>(updateProfile, {
    ok: true,
  });
  const [displayName, setDisplayName] = useState(props.displayName);
  const nameError = state.field === 'displayName' ? state.error : undefined;

  return (
    <form action={formAction} className="space-y-16">
      {/* Carried so the action can invalidate the public profile route, which is keyed by handle. */}
      <input type="hidden" name="handle" value={props.handle} />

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
            aria-describedby={nameError ? 'displayName-hint displayName-error' : 'displayName-hint'}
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
        <p className="mt-4 text-xs text-text-muted">{t('settings.handleNotEditable')}</p>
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
                defaultValue={props[field.name]}
                rows={3}
                maxLength={field.max}
                className="nx-input resize-y"
                aria-describedby={field.hint ? `${field.name}-hint` : undefined}
              />
            ) : (
              <input
                id={field.name}
                name={field.name}
                type={field.name === 'websiteUrl' ? 'url' : 'text'}
                defaultValue={props[field.name]}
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

        <p className="text-xs text-text-subtle">{t('settings.profilePage.clearNote')}</p>
      </div>

      {state.error && !nameError ? (
        <p role="alert" className="text-sm text-danger">
          {state.error}
        </p>
      ) : null}

      {state.saved ? (
        // Only after a confirmed save — the initial state is not one. Announced rather than only seen.
        <p aria-live="polite" className="text-sm text-success">
          {t('common.saved')}
        </p>
      ) : null}

      <div className="flex items-center gap-8">
        <SaveButton />
        {props.handle ? (
          <Link href={`/u/${props.handle}`} className="nx-btn-secondary">
            {t('notifications.viewProfile')}
          </Link>
        ) : null}
      </div>
    </form>
  );
}
