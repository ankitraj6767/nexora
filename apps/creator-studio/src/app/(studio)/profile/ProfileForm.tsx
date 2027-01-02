'use client';

import { useRef, useState, type ChangeEvent } from 'react';
import { updateProfile, readProfileText, type ProfileFormState } from './actions';
import {
  changedText,
  matchesTextMutation,
  normalizeLinks,
  sameLinks,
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
  const [links, setLinks] = useState(profile.links);
  const [state, setState] = useState<ProfileFormState>({});
  const [pending, setPending] = useState(false);
  const gate = useRef(false);

  function accepted(saved: ProfileText) {
    setBase(saved);
    setDraft(saved.values);
    setLinks(saved.links);
    setState({ saved });
  }
  async function save() {
    if (gate.current || state.check) return;
    gate.current = true;
    setPending(true);
    setState({});
    try {
      const result = await updateProfile(base, draft, links);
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
        const normalized = normalizeLinks(links);
        const dirtyLinks = !sameLinks(base.links, links);
        const changedLinks = dirtyLinks && !sameLinks(base.links, normalized.links);
        if (
          (!dirtyLinks || !Object.keys(normalized.errors).length) &&
          matchesTextMutation(
            base,
            changedText(base, draft, true),
            result.saved,
            changedLinks ? normalized.links : undefined,
          )
        )
          accepted(result.saved);
        else {
          // Preserve only dirty values. Untouched fields follow the latest confirmed self-read.
          const changes = changedText(base, draft, true);
          setBase(result.saved);
          setDraft({ ...result.saved.values, ...changes });
          if (!dirtyLinks || (!changedLinks && !Object.keys(normalized.errors).length))
            setLinks(result.saved.links);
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

      <fieldset disabled={pending || Boolean(state.check)} className="space-y-12">
        <legend className="nx-label">Profile links</legend>
        <p className="text-xs text-text-subtle">
          Add up to five links in display order. The first is also your website on older clients.
          Labels are optional (up to 40 characters). Links can be opened by people who can view your
          profile.
        </p>
        {state.fieldErrors?.links ? (
          <p className="text-xs text-danger">{state.fieldErrors.links}</p>
        ) : null}
        {links.length === 0 ? <p className="text-sm text-text-subtle">No profile links.</p> : null}
        {links.map((link, i) => (
          <div key={i} className="space-y-8 rounded-md border border-border p-12">
            {(['url', 'label'] as const).map((field) => {
              const id = `link-${i}-${field}`;
              const error = state.fieldErrors?.[`links[${i}].${field}`];
              return (
                <div key={field}>
                  <label htmlFor={id} className="nx-label">
                    Link {i + 1} {field === 'url' ? 'URL' : 'label'}
                  </label>
                  <input
                    id={id}
                    name={id}
                    type="text"
                    inputMode={field === 'url' ? 'url' : 'text'}
                    className="nx-input"
                    value={link[field]}
                    maxLength={field === 'url' ? 500 : 200}
                    aria-invalid={error ? true : undefined}
                    aria-describedby={error ? `${id}-error` : undefined}
                    onChange={(event) => {
                      setLinks(
                        links.map((row, index) =>
                          index === i ? { ...row, [field]: event.target.value } : row,
                        ),
                      );
                      setState({});
                    }}
                  />
                  {error ? (
                    <p id={`${id}-error`} className="text-xs text-danger">
                      {error}
                    </p>
                  ) : null}
                </div>
              );
            })}
            <div className="flex flex-wrap gap-8">
              {([-1, 1] as const).map((direction) => (
                <button
                  key={direction}
                  type="button"
                  className="nx-btn-secondary"
                  disabled={i + direction < 0 || i + direction >= links.length}
                  onClick={() => {
                    const next = [...links];
                    const current = next[i];
                    const adjacent = next[i + direction];
                    if (!current || !adjacent) return;
                    [next[i], next[i + direction]] = [adjacent, current];
                    setLinks(next);
                    setState({});
                  }}
                >
                  Move link {i + 1} {direction === -1 ? 'up' : 'down'}
                </button>
              ))}
              <button
                type="button"
                className="nx-btn-secondary"
                onClick={() => {
                  setLinks(links.filter((_, index) => index !== i));
                  setState({});
                }}
              >
                Remove link {i + 1}
              </button>
            </div>
          </div>
        ))}
        <button
          type="button"
          className="nx-btn-secondary"
          disabled={links.length >= 5}
          onClick={() => {
            setLinks([...links, { url: '', label: '' }]);
            setState({});
          }}
        >
          Add link
        </button>
      </fieldset>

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
