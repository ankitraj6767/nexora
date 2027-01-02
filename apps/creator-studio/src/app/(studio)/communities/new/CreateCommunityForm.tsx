'use client';

import { useRef, useState } from 'react';
import Link from 'next/link';
import { createCommunity, checkCreationOwner, type CreationResult } from './actions';
import { VISIBILITIES, createBody, type CommunityDraft } from './create-receipt';

const visibilityCopy = {
  PUBLIC: 'Anyone can find the community and read its posts.',
  RESTRICTED:
    'People can find the community and read its rules. Only members can read its community content.',
  PRIVATE: 'Only members can find the community. Join approval is required.',
};
const initial: CommunityDraft = {
  name: '',
  slug: '',
  category: '',
  description: '',
  visibility: '',
  approvalRequired: false,
  postApprovalRequired: false,
  memberInviteEnabled: true,
};
const fields = [
  ['name', 'Community name', 120],
  ['slug', 'Address', 60],
  ['category', 'Category (optional)', 48],
  ['description', 'Description (optional)', 2000],
] as const;
export function CreateCommunityForm({ owner }: { owner: string }) {
  const [draft, setDraft] = useState(initial);
  const [state, setState] = useState<CreationResult>({});
  const [pending, setPending] = useState(false);
  const [reviewed, setReviewed] = useState(false);
  const [reviewFailed, setReviewFailed] = useState(false);
  const gate = useRef(false),
    locked = useRef(false);
  const frozen = pending || Boolean(state.check) || Boolean(state.saved);
  async function submit() {
    if (gate.current || locked.current || frozen) return;
    if (!createBody(draft)) {
      setState({ error: 'Enter a valid name, permanent address and visibility before creating.' });
      return;
    }
    gate.current = true;
    setPending(true);
    try {
      const result = await createCommunity(owner, draft);
      if (result.saved || result.check) locked.current = true;
      setState(result);
    } catch {
      locked.current = true;
      setState({
        check: true,
        error:
          'Community creation could not be confirmed. Review your communities before starting another. Do not submit this draft again.',
      });
    } finally {
      gate.current = false;
      setPending(false);
    }
  }
  async function review() {
    if (gate.current || !state.check) return;
    gate.current = true;
    setPending(true);
    setReviewed(false);
    setReviewFailed(false);
    try {
      const confirmed = await checkCreationOwner(owner);
      setReviewed(confirmed);
      setReviewFailed(!confirmed);
    } catch {
      setReviewFailed(true);
    } finally {
      gate.current = false;
      setPending(false);
    }
  }
  if (state.saved)
    return (
      <section className="nx-card space-y-12 p-24">
        <p role="status" className="text-success">
          Community created: c/{state.saved.slug}
        </p>
        <Link href={`/communities/${state.saved.id}`} prefetch={false} className="nx-btn-primary">
          Open community
        </Link>
      </section>
    );
  return (
    <form
      className="nx-card space-y-16 p-24"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      {state.error ? (
        <p role="alert" className="rounded-md bg-danger-subtle px-12 py-8 text-danger">
          {state.error}
        </p>
      ) : null}
      <fieldset disabled={frozen} className="space-y-16">
        {fields.map(([field, label, max]) => {
          const error = state.fieldErrors?.[field];
          const common = {
            id: field,
            name: field,
            value: draft[field],
            maxLength: max,
            className: 'nx-input',
            required: field === 'name' || field === 'slug',
            'aria-invalid': error ? true : undefined,
            'aria-describedby': error ? `${field}-error` : undefined,
            onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
              setDraft({ ...draft, [field]: event.target.value });
              setState({});
            },
          };
          return (
            <div key={field}>
              <label htmlFor={field} className="nx-label">
                {label}
              </label>
              {field === 'description' ? <textarea {...common} rows={3} /> : <input {...common} />}
              {field === 'slug' ? (
                <p className="text-xs text-text-subtle">
                  Permanent c/ address: 3–60 lowercase letters, numbers, hyphens and underscores;
                  start and end with a letter or number.
                </p>
              ) : null}
              {error ? (
                <p id={`${field}-error`} className="text-xs text-danger">
                  {error}
                </p>
              ) : null}
            </div>
          );
        })}
        <div>
          <label htmlFor="visibility" className="nx-label">
            Visibility
          </label>
          <select
            id="visibility"
            name="visibility"
            className="nx-input"
            value={draft.visibility}
            required
            onChange={(event) => {
              const value = VISIBILITIES.find((v) => v === event.target.value) ?? '';
              setDraft({ ...draft, visibility: value });
              setState({});
            }}
          >
            <option value="">Choose visibility</option>
            {VISIBILITIES.map((v) => (
              <option key={v} value={v}>
                {v[0] + v.slice(1).toLowerCase()}
              </option>
            ))}
          </select>
          {draft.visibility ? (
            <p className="text-xs text-text-subtle">{visibilityCopy[draft.visibility]}</p>
          ) : null}
        </div>
        <label className="flex items-center gap-8">
          <input
            name="approvalRequired"
            type="checkbox"
            checked={draft.visibility === 'PRIVATE' || draft.approvalRequired}
            disabled={draft.visibility === 'PRIVATE'}
            onChange={(event) => {
              setDraft({ ...draft, approvalRequired: event.target.checked });
              setState({});
            }}
          />{' '}
          Require approval to join
        </label>
        <label className="flex items-center gap-8">
          <input
            name="postApprovalRequired"
            type="checkbox"
            checked={draft.postApprovalRequired}
            onChange={(event) => {
              setDraft({ ...draft, postApprovalRequired: event.target.checked });
              setState({});
            }}
          />{' '}
          Require post approval
        </label>
        <label className="flex items-center gap-8">
          <input
            name="memberInviteEnabled"
            type="checkbox"
            checked={draft.memberInviteEnabled}
            onChange={(event) => {
              setDraft({ ...draft, memberInviteEnabled: event.target.checked });
              setState({});
            }}
          />{' '}
          Allow members to invite others
        </label>
        <p className="text-xs text-text-subtle">
          When member invites are disabled, moderators can still invite. Your selected visibility
          and settings apply to the new community.
        </p>
      </fieldset>
      {state.check ? (
        <div className="space-y-8">
          <button
            type="button"
            disabled={pending}
            className="nx-btn-secondary"
            onClick={() => void review()}
          >
            Confirm current account for review
          </button>
          {reviewed ? (
            <>
              <p className="text-sm text-text-subtle">
                Review your current community listing. A listing cannot confirm the original
                creation request.
              </p>
              <Link
                href="/communities"
                prefetch={false}
                target="_blank"
                rel="noopener noreferrer"
                className="nx-btn-secondary"
              >
                Review my communities
              </Link>
            </>
          ) : (
            <p className="text-sm text-text-subtle">
              {reviewFailed
                ? 'The original account could not be confirmed. Your draft is retained.'
                : 'Your draft is retained. Confirm the original account to review the listing.'}
            </p>
          )}
        </div>
      ) : (
        <button type="submit" disabled={pending} className="nx-btn-primary">
          {pending ? 'Creating…' : 'Create community'}
        </button>
      )}
    </form>
  );
}
