'use client';

import { useRef, useState, type ChangeEvent } from 'react';
import { updateProfile, readProfileText, type ProfileFormState } from './actions';
import {
  changedText,
  matchesTextMutation,
  type ProfileText,
  type TextField,
  type TextValues,
} from './profile-text-receipt';

interface Field {
  name: TextField;
  label: string;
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
export function ProfileForm({ profile }: { profile: ProfileText }) {
  const [base, setBase] = useState(profile);
  const [draft, setDraft] = useState<TextValues>(profile.values);
  const [state, setState] = useState<ProfileFormState>({});
  const [pending, setPending] = useState(false);
  const gate = useRef(false);

  function accepted(saved: ProfileText) {
    setBase(saved);
    setDraft(saved.values);
    setState({ saved });
  }
  async function save() {
    if (gate.current || state.check) return;
    gate.current = true;
    setPending(true);
    setState({});
    try {
      const result = await updateProfile(base, draft);
      if (result.saved?.userId === base.userId) accepted(result.saved);
      else if (result.saved)
        setState({
          check: true,
          error:
            'The original profile account could not be confirmed. Review your session before continuing.',
        });
      else setState(result);
    } catch {
      setState({
        check: true,
        error:
          'The profile change could not be confirmed. Check your current profile before trying again.',
      });
    } finally {
      gate.current = false;
      setPending(false);
    }
  }
  async function check() {
    if (gate.current || !state.check) return;
    gate.current = true;
    setPending(true);
    try {
      const result = await readProfileText(base.userId);
      if (result.saved?.userId === base.userId) {
        if (matchesTextMutation(base, changedText(base, draft), result.saved))
          accepted(result.saved);
        else {
          // Preserve only dirty values. Untouched fields follow the latest confirmed self-read.
          const changes = changedText(base, draft);
          setBase(result.saved);
          setDraft({ ...result.saved.values, ...changes });
          setState({
            error:
              'Current profile details differ from your draft. Your edits are retained; review before saving again.',
          });
        }
      } else
        setState({
          check: true,
          error: result.error ?? 'The current profile could not be confirmed.',
        });
    } catch {
      setState({
        check: true,
        error: 'The current profile could not be confirmed. Check again before retrying.',
      });
    } finally {
      gate.current = false;
      setPending(false);
    }
  }

  const fields: Field[] = [
    {
      name: 'displayName',
      label: 'Name',
      maxLength: 200,
      required: true,
    },
    {
      name: 'bio',
      label: 'Bio',
      maxLength: 300,
      multiline: true,
      hint: 'Up to 300 characters.',
    },
    { name: 'pronouns', label: 'Pronouns', maxLength: 40 },
    { name: 'locationText', label: 'Location', maxLength: 120 },
    {
      name: 'websiteUrl',
      label: 'Website',
      maxLength: 500,
      type: 'url',
      hint: 'Your first profile link. Clearing it promotes the next link if one exists; other links stay.',
    },
    { name: 'workplace', label: 'Work', maxLength: 120 },
    { name: 'education', label: 'Education', maxLength: 120 },
  ];

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
      className="nx-card space-y-16 p-16"
      noValidate
    >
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
          value: draft[field.name],
          disabled: pending || Boolean(state.check),
          onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
            setDraft({ ...draft, [field.name]: event.target.value });
            setState({});
          },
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
        {state.check ? (
          <button type="button" className="nx-btn-secondary" disabled={pending} onClick={check}>
            Check current profile
          </button>
        ) : (
          <button type="submit" className="nx-btn-primary" disabled={pending}>
            {pending ? 'Saving…' : 'Save profile'}
          </button>
        )}
        {state.saved ? (
          <button
            type="button"
            className="nx-btn-secondary ml-8"
            onClick={() => window.location.reload()}
          >
            Refresh profile header
          </button>
        ) : null}
      </div>
    </form>
  );
}
