'use client';

import { useId, useRef, useState } from 'react';
import { deleteMedia, saveAltText, readMediaMutation } from './actions';

export function MediaItemControls({
  ownerId,
  assetId,
  altText,
  canDescribe,
  inUse,
  onAltText,
  onDeleted,
}: {
  ownerId: string;
  assetId: string;
  altText?: string;
  canDescribe: boolean;
  inUse: boolean;
  onAltText: (value: string) => void;
  onDeleted: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [current, setCurrent] = useState(altText ?? '');
  const [draft, setDraft] = useState(altText ?? '');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState(false);
  const [uncertain, setUncertain] = useState<'alt' | 'delete' | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const gate = useRef(false);
  const fieldId = useId();

  function descriptionSaved(value: string) {
    setCurrent(value);
    setDraft(value);
    onAltText(value);
    setEditing(false);
    setUncertain(null);
    setError(null);
    setNotice(true);
  }
  function form() {
    const data = new FormData();
    data.set('assetId', assetId);
    data.set('altText', draft);
    return data;
  }
  async function save() {
    if (gate.current || uncertain) return;
    gate.current = true;
    setPending(true);
    setError(null);
    setNotice(false);
    try {
      const result = await saveAltText(ownerId, {}, form());
      if (result.saved !== undefined) descriptionSaved(result.saved);
      else {
        setError(result.error ?? 'The description could not be confirmed.');
        if (result.check) setUncertain('alt');
      }
    } catch {
      setError(
        'The description could not be confirmed. Check the current description before retrying.',
      );
      setUncertain('alt');
    } finally {
      gate.current = false;
      setPending(false);
    }
  }
  async function remove() {
    if (gate.current || uncertain) return;
    gate.current = true;
    setPending(true);
    setError(null);
    setNotice(false);
    try {
      const result = await deleteMedia(ownerId, {}, form());
      if (result.done === 'Deleted') onDeleted();
      else {
        setError(result.error ?? 'Deletion could not be confirmed.');
        if (result.check) setUncertain('delete');
      }
    } catch {
      setError('Deletion could not be confirmed. Check the file before trying again.');
      setUncertain('delete');
    } finally {
      gate.current = false;
      setPending(false);
    }
  }
  async function check() {
    if (gate.current || !uncertain) return;
    gate.current = true;
    setPending(true);
    setError(null);
    try {
      const result = await readMediaMutation(ownerId, assetId);
      if (result.unavailable) {
        setUnavailable(true);
        setError('This file is no longer available. That does not confirm the requested change.');
      } else if (result.current !== undefined) {
        if (uncertain === 'alt' && result.current === draft.trim())
          descriptionSaved(result.current);
        else {
          setCurrent(result.current);
          onAltText(result.current);
          setUncertain(null);
          setError(
            uncertain === 'alt'
              ? 'The current description is different. Your draft is retained; review it before saving again.'
              : 'The file is still available. You may confirm deletion again.',
          );
        }
      } else setError(result.error ?? 'The current file could not be verified.');
    } catch {
      setError('The current file could not be verified. Check again before retrying.');
    } finally {
      gate.current = false;
      setPending(false);
    }
  }
  return (
    <div className="space-y-8">
      {canDescribe &&
        (editing ? (
          <form
            className="space-y-8"
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <label htmlFor={fieldId} className="nx-label">
              Description (alt text)
            </label>
            <textarea
              id={fieldId}
              rows={3}
              maxLength={1000}
              className="nx-input resize-y text-sm"
              value={draft}
              disabled={pending || Boolean(uncertain)}
              onChange={(event) => setDraft(event.target.value)}
              aria-describedby={`${fieldId}-hint`}
            />
            <p id={`${fieldId}-hint`} className="text-xs text-text-subtle">
              Describe what’s in it for people who can’t see it. Leave empty to remove the
              description.
            </p>
            {!uncertain && (
              <div className="flex gap-8">
                <button type="submit" className="nx-btn-primary px-12 text-xs" disabled={pending}>
                  {pending ? 'Saving…' : 'Save'}
                </button>
                <button
                  type="button"
                  className="nx-btn-ghost px-8 text-xs"
                  disabled={pending}
                  onClick={() => {
                    setEditing(false);
                    setError(null);
                  }}
                >
                  Cancel
                </button>
              </div>
            )}
          </form>
        ) : (
          <div className="space-y-4">
            <p className="text-xs text-text-muted">
              {current ? (
                <>
                  <span className="font-medium text-text">Alt text:</span> {current}
                </>
              ) : (
                <span className="text-warning">No description</span>
              )}
            </p>
            {notice && (
              <p role="status" className="text-xs text-success">
                Description saved.
              </p>
            )}
            {!confirming && !uncertain && (
              <button
                type="button"
                className="nx-btn-ghost px-8 text-xs"
                disabled={pending}
                onClick={() => {
                  setDraft(current);
                  setEditing(true);
                  setNotice(false);
                  setError(null);
                }}
              >
                {current ? 'Edit description' : 'Add description'}
              </button>
            )}
          </div>
        ))}
      {!editing &&
        !uncertain &&
        (confirming ? (
          <form
            className="flex flex-wrap items-center gap-8"
            onSubmit={(event) => {
              event.preventDefault();
              void remove();
            }}
          >
            <span className="text-xs text-text-muted">
              {inUse
                ? 'Delete it? Where it’s used, it will show as missing.'
                : 'Delete this file permanently?'}
            </span>
            <button type="submit" className="nx-btn-danger px-12 text-xs" disabled={pending}>
              {pending ? 'Deleting…' : 'Confirm'}
            </button>
            <button
              type="button"
              className="nx-btn-ghost px-8 text-xs"
              disabled={pending}
              onClick={() => {
                setConfirming(false);
                setError(null);
              }}
            >
              Cancel
            </button>
          </form>
        ) : (
          <button
            type="button"
            className="nx-btn-ghost px-8 text-xs"
            disabled={pending}
            onClick={() => {
              setConfirming(true);
              setNotice(false);
              setError(null);
            }}
          >
            Delete
          </button>
        ))}
      {error && (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      )}
      {uncertain && !unavailable && (
        <button
          type="button"
          className="nx-btn-secondary text-xs"
          disabled={pending}
          onClick={check}
        >
          {uncertain === 'alt' ? 'Check current description' : 'Check file status'}
        </button>
      )}
      {unavailable && (
        <button
          type="button"
          className="nx-btn-secondary text-xs"
          onClick={() => window.location.assign('/library')}
        >
          Refresh library
        </button>
      )}
    </div>
  );
}
