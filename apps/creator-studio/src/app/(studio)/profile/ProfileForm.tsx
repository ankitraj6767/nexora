'use client';

import { useActionState } from 'react';
import { updateProfile, type ProfileFormState } from './actions';

interface Field {
  name: string;
  label: string;
  value?: string;
  maxLength: number;
  type?: 'text' | 'url';
  multiline?: boolean;
  hint?: string;
  required?: boolean;
}

/**
 * The creator-facing profile text: name, bio, pronouns, location, website, work and education.
 *
 * Limits are the API's own (`UpdateProfileRequest`); the server is still the one that decides, and its per-field
 * sentences are shown under the field they belong to. Clearing a field and saving removes it from the profile.
 */
export function ProfileForm({
  profile,
}: {
  profile: {
    displayName?: string;
    bio?: string;
    pronouns?: string;
    locationText?: string;
    websiteUrl?: string;
    workplace?: string;
    education?: string;
  };
}) {
  const [state, action, pending] = useActionState<ProfileFormState, FormData>(updateProfile, {});

  const fields: Field[] = [
    {
      name: 'displayName',
      label: 'Name',
      value: profile.displayName,
      maxLength: 200,
      required: true,
    },
    {
      name: 'bio',
      label: 'Bio',
      value: profile.bio,
      maxLength: 300,
      multiline: true,
      hint: 'Up to 300 characters.',
    },
    { name: 'pronouns', label: 'Pronouns', value: profile.pronouns, maxLength: 40 },
    { name: 'locationText', label: 'Location', value: profile.locationText, maxLength: 120 },
    {
      name: 'websiteUrl',
      label: 'Website',
      value: profile.websiteUrl,
      maxLength: 500,
      type: 'url',
      hint: 'One link, shown on your profile.',
    },
    { name: 'workplace', label: 'Work', value: profile.workplace, maxLength: 120 },
    { name: 'education', label: 'Education', value: profile.education, maxLength: 120 },
  ];

  return (
    <form action={action} className="nx-card space-y-16 p-16" noValidate>
      {state.error ? (
        <p role="alert" className="rounded-md bg-danger-subtle px-12 py-8 text-sm text-danger">
          {state.error}
        </p>
      ) : null}
      {state.saved ? (
        <p role="status" className="text-sm text-success">
          Profile saved.
        </p>
      ) : null}

      {fields.map((field) => {
        const error = state.fieldErrors?.[field.name];
        const describedBy = [
          field.hint ? `${field.name}-hint` : null,
          error ? `${field.name}-error` : null,
        ]
          .filter(Boolean)
          .join(' ');
        const common = {
          id: field.name,
          name: field.name,
          className: field.multiline ? 'nx-input resize-y' : 'nx-input',
          defaultValue: field.value ?? '',
          maxLength: field.maxLength,
          'aria-invalid': error ? true : undefined,
          'aria-describedby': describedBy || undefined,
          required: field.required,
        };
        return (
          <div key={field.name}>
            <label htmlFor={field.name} className="nx-label">
              {field.label}
            </label>
            {field.multiline ? (
              <textarea rows={3} {...common} />
            ) : (
              <input type={field.type ?? 'text'} {...common} />
            )}
            {field.hint ? (
              <p id={`${field.name}-hint`} className="mt-4 text-xs text-text-subtle">
                {field.hint}
              </p>
            ) : null}
            {error ? (
              <p id={`${field.name}-error`} className="mt-4 text-xs text-danger">
                {error}
              </p>
            ) : null}
          </div>
        );
      })}

      <div className="flex justify-end">
        <button type="submit" className="nx-btn-primary" disabled={pending}>
          {pending ? 'Saving…' : 'Save profile'}
        </button>
      </div>
    </form>
  );
}
