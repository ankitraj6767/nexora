'use client';

import { useActionState } from 'react';
import { useFormStatus } from 'react-dom';
import Link from 'next/link';
import { updateProfile } from '../settings-actions';
import type { ActionResult } from '../../actions';

/**
 * The profile edit form.
 *
 * <h2>What is editable, and what is not</h2>
 * Six fields, matching `PATCH /users/me/profile` exactly: bio, pronouns, location, website, workplace,
 * education. Handle and display name are shown read-only because that endpoint does not accept them —
 * the handle has a reservation and confusable-skeleton check behind it, and changing one needs handle
 * history so old links keep working.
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
    label: 'Bio',
    max: 300,
    multiline: true,
    hint: 'A short description. Who can see it is a separate privacy setting.',
  },
  {
    name: 'pronouns',
    label: 'Pronouns',
    max: 40,
    multiline: false,
    hint: 'Shown to anyone who can see your profile.',
  },
  {
    name: 'locationText',
    label: 'Location',
    max: 120,
    multiline: false,
    hint: 'Free text, not a verified place. Followers-only by default.',
  },
  {
    name: 'websiteUrl',
    label: 'Website',
    max: 500,
    multiline: false,
    hint: 'Links on your profile are marked so they pass no search ranking.',
  },
  { name: 'workplace', label: 'Work', max: 120, multiline: false, hint: '' },
  { name: 'education', label: 'Education', max: 120, multiline: false, hint: '' },
] as const;

function SaveButton() {
  const { pending } = useFormStatus();
  return (
    <button type="submit" className="nx-btn-primary px-20" disabled={pending}>
      <span aria-live="polite">{pending ? 'Saving…' : 'Save changes'}</span>
    </button>
  );
}

export function ProfileForm(props: {
  handle: string;
  displayName: string;
  bio: string;
  pronouns: string;
  locationText: string;
  websiteUrl: string;
  workplace: string;
  education: string;
}) {
  const [state, formAction] = useActionState<ActionResult, FormData>(updateProfile, { ok: true });

  return (
    <form action={formAction} className="space-y-16">
      {/* Carried so the action can invalidate the public profile route, which is keyed by handle. */}
      <input type="hidden" name="handle" value={props.handle} />

      <div className="nx-card p-16">
        <h2 className="text-base font-semibold">Identity</h2>
        <p className="mt-4 text-xs text-text-muted">
          Your handle and display name are not editable here yet. Changing a handle needs handle
          history so that existing links keep working, and that is not built.
        </p>
        <dl className="mt-12 space-y-8">
          <div>
            <dt className="text-xs text-text-muted">Handle</dt>
            <dd className="text-sm text-text">@{props.handle}</dd>
          </div>
          <div>
            <dt className="text-xs text-text-muted">Display name</dt>
            <dd className="text-sm text-text">{props.displayName}</dd>
          </div>
        </dl>
      </div>

      <div className="nx-card space-y-16 p-16">
        <h2 className="text-base font-semibold">About you</h2>

        {FIELDS.map((field) => (
          <div key={field.name}>
            <label htmlFor={field.name} className="nx-label">
              {field.label}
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
                {field.hint}
              </p>
            ) : null}
          </div>
        ))}

        <p className="text-xs text-text-subtle">
          Clearing a field and saving removes it. There is no avatar or cover image yet — the
          platform has no way to upload one.
        </p>
      </div>

      {state.error ? (
        <p role="alert" className="text-sm text-danger">
          {state.error}
        </p>
      ) : null}

      {state.ok && state.error === undefined ? (
        // Only after a confirmed save. Shown via aria-live so it is announced rather than only seen.
        <p aria-live="polite" className="text-sm text-success">
          Saved.
        </p>
      ) : null}

      <div className="flex items-center gap-8">
        <SaveButton />
        {props.handle ? (
          <Link href={`/u/${props.handle}`} className="nx-btn-secondary">
            View profile
          </Link>
        ) : null}
      </div>
    </form>
  );
}
