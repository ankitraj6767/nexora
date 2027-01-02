'use client';

import { useRef, useState, type ChangeEvent } from 'react';
import {
  readPresentation,
  updatePresentation,
  type PresentationResult,
} from './presentation-actions';
import {
  matchesPresentation,
  PRESENTATION_FIELDS,
  PRESENTATION_LIMITS,
  presentationChanges,
  samePresentation,
  type CommunityPresentation,
  type PresentationValues,
} from './presentation-receipt';
const labels = {
  name: 'Community name',
  description: 'Description',
  category: 'Category',
} as const;
export function CommunityPresentationForm({ community }: { community: CommunityPresentation }) {
  const [base, setBase] = useState(community);
  const [draft, setDraft] = useState<PresentationValues>(community.values);
  const [result, setResult] = useState<PresentationResult>({});
  const [pending, setPending] = useState(false);
  const gate = useRef(false);
  function accept(saved: CommunityPresentation) {
    setBase(saved);
    setDraft(saved.values);
    setResult({ saved });
  }
  async function save() {
    if (gate.current || result.check) return;
    gate.current = true;
    setPending(true);
    setResult({});
    try {
      const next = await updatePresentation(base, draft);
      if (next.saved) accept(next.saved);
      else setResult(next);
    } catch {
      setResult({
        error: 'The edit could not be confirmed. Check current details before trying again.',
        check: true,
      });
    } finally {
      gate.current = false;
      setPending(false);
    }
  }
  async function check() {
    if (gate.current || !result.check) return;
    gate.current = true;
    setPending(true);
    try {
      const fresh = (await readPresentation(base)).saved;
      const changes = presentationChanges(base, draft);
      if (fresh && samePresentation(base, fresh)) {
        if (matchesPresentation(base, changes, fresh, true)) accept(fresh);
        else {
          setBase(fresh);
          setDraft({ ...fresh.values, ...changes });
          setResult({
            error:
              'Current details differ. Your draft edits are retained; review before saving again.',
          });
        }
      } else
        setResult({
          error:
            'The community owner or current details could not be confirmed. Your draft is retained.',
          check: true,
        });
    } catch {
      setResult({
        error: 'Current details could not be checked. Your draft is retained.',
        check: true,
      });
    } finally {
      gate.current = false;
      setPending(false);
    }
  }
  return (
    <form
      className="nx-card space-y-16 p-16"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      {result.error ? (
        <p role="alert" className="text-sm text-danger">
          {result.error}
        </p>
      ) : null}
      {result.saved ? (
        <p role="status" className="text-sm text-success">
          Community details saved.
        </p>
      ) : null}
      {PRESENTATION_FIELDS.map((field) => {
        const attrs = {
          id: `community-${field}`,
          name: field,
          value: draft[field],
          className: 'nx-input',
          disabled: pending || Boolean(result.check),
          onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
            setDraft({ ...draft, [field]: event.target.value });
            setResult({});
          },
        };
        return (
          <div key={field}>
            <label htmlFor={attrs.id} className="nx-label">
              {labels[field]}
            </label>
            {field === 'description' ? (
              <textarea rows={4} {...attrs} />
            ) : (
              <input type="text" {...attrs} />
            )}
            <p className="text-xs text-text-muted">
              {field === 'name' ? 'Required.' : 'Optional; leave blank to remove.'} Up to{' '}
              {PRESENTATION_LIMITS[field]} characters.
            </p>
            {result.fieldErrors?.[field] ? (
              <p className="text-xs text-danger">{result.fieldErrors[field]}</p>
            ) : null}
          </div>
        );
      })}
      <p className="text-xs text-text-muted">
        These details describe your community. Its address, visibility, approval settings, roles and
        images are unchanged.
      </p>
      <div className="flex flex-wrap gap-8">
        {result.check ? (
          <button type="button" className="nx-btn-secondary" disabled={pending} onClick={check}>
            Check current details
          </button>
        ) : (
          <button type="submit" className="nx-btn-primary" disabled={pending}>
            {pending ? 'Saving…' : 'Save details'}
          </button>
        )}
        {result.saved ? (
          <button
            type="button"
            className="nx-btn-secondary"
            onClick={() => window.location.reload()}
          >
            Refresh community header
          </button>
        ) : null}
      </div>
    </form>
  );
}
