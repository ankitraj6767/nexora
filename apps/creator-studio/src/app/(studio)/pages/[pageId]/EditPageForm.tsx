'use client';
import { useRef, useState, type ChangeEvent } from 'react';
import Link from 'next/link';
import { updatePage, readManagedPage, type PageFormState } from '../actions';
import {
  pageChanges,
  PAGE_ADDRESS_MAX,
  CTA_TYPES,
  needsCtaUrl,
  matchesPageEdit,
  samePage,
  type ManagedPage,
  type PageFields,
  type PageField,
} from '../page-receipt';
const FIELDS: { name: PageField; label: string; type?: string; multiline?: boolean }[] = [
  { name: 'name', label: 'Name' },
  { name: 'category', label: 'Category' },
  { name: 'description', label: 'Description', multiline: true },
  { name: 'contactEmail', label: 'Contact email', type: 'email' },
  { name: 'contactPhone', label: 'Contact phone', type: 'tel' },
  { name: 'contactAddress', label: 'Business contact address', multiline: true },
  { name: 'websiteUrl', label: 'Website', type: 'url' },
];
export function EditPageForm({ page }: { page: ManagedPage }) {
  const [base, setBase] = useState(page);
  const [draft, setDraft] = useState<PageFields>(page.values);
  const [state, setState] = useState<PageFormState>({});
  const [pending, setPending] = useState(false);
  const gate = useRef(false);
  function accepted(saved: ManagedPage) {
    setBase(saved);
    setDraft(saved.values);
    setState({ saved });
  }
  async function submit() {
    if (gate.current || state.check) return;
    gate.current = true;
    setPending(true);
    setState({});
    try {
      const result = await updatePage(base, draft);
      if (result.saved) accepted(result.saved);
      else setState(result);
    } catch {
      setState({
        error: 'The edit could not be confirmed. Check current details before trying again.',
        check: true,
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
      const result = await readManagedPage(base.id);
      const actual = result.saved;
      const changes = pageChanges(base, draft);
      if (actual && samePage(base, actual) && base.state === actual.state) {
        if (matchesPageEdit(base, changes, actual)) accepted(actual);
        else {
          setBase(actual);
          setDraft({ ...actual.values, ...changes });
          setState({
            error:
              'Current details differ. Your draft edits are retained; review before saving again.',
          });
        }
      } else
        setState({
          error:
            'The page or management role changed. Refresh to review your page; your draft is retained.',
          check: true,
        });
    } catch {
      setState({
        error: 'The page could not be confirmed. Check again before retrying.',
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
        void submit();
      }}
    >
      {state.error && (
        <p role="alert" className="text-sm text-danger">
          {state.error}
        </p>
      )}
      {state.saved && (
        <p role="status" className="text-sm text-success">
          Page details saved.
        </p>
      )}
      {FIELDS.map((field) => {
        const input = {
          id: field.name,
          name: field.name,
          value: draft[field.name],
          className: 'nx-input',
          disabled: pending || Boolean(state.check),
          onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
            setDraft({ ...draft, [field.name]: event.target.value });
            setState({});
          },
        };
        return (
          <div key={field.name}>
            <label htmlFor={field.name} className="nx-label">
              {field.label}
            </label>
            {field.multiline ? (
              <textarea rows={3} {...input} />
            ) : (
              <input type={field.type ?? 'text'} {...input} />
            )}
            {field.name === 'contactAddress' ? (
              <p className="text-xs text-text-muted">
                Optional. This contact address may be visible on your published page. Use at most{' '}
                {PAGE_ADDRESS_MAX} characters; leave blank to remove it.
              </p>
            ) : null}
            {state.fieldErrors?.[field.name] && (
              <p className="text-xs text-danger">{state.fieldErrors[field.name]}</p>
            )}
          </div>
        );
      })}
      <div>
        <label htmlFor="ctaType" className="nx-label">
          Page action button
        </label>
        <select
          id="ctaType"
          name="ctaType"
          className="nx-input"
          value={draft.ctaType}
          disabled={pending || Boolean(state.check)}
          onChange={(event) => {
            const ctaType = event.target.value;
            setDraft({ ...draft, ctaType, ctaUrl: needsCtaUrl(ctaType) ? draft.ctaUrl : '' });
            setState({});
          }}
        >
          <option value="">No action button</option>
          {CTA_TYPES.map((type) => (
            <option key={type} value={type}>
              {type.toLowerCase().replaceAll('_', ' ')}
            </option>
          ))}
        </select>
        {state.fieldErrors?.ctaType && (
          <p className="text-xs text-danger">{state.fieldErrors.ctaType}</p>
        )}
        {draft.ctaType === 'CALL' || draft.ctaType === 'EMAIL' ? (
          <p className="text-sm text-text-muted">
            Uses the contact {draft.ctaType === 'CALL' ? 'phone' : 'email'} above.
          </p>
        ) : null}
      </div>
      {needsCtaUrl(draft.ctaType) ? (
        <div>
          <label htmlFor="ctaUrl" className="nx-label">
            Action button HTTPS link
          </label>
          <input
            id="ctaUrl"
            name="ctaUrl"
            type="url"
            className="nx-input"
            value={draft.ctaUrl}
            disabled={pending || Boolean(state.check)}
            onChange={(event) => {
              setDraft({ ...draft, ctaUrl: event.target.value });
              setState({});
            }}
          />
          {state.fieldErrors?.ctaUrl && (
            <p className="text-xs text-danger">{state.fieldErrors.ctaUrl}</p>
          )}
        </div>
      ) : null}
      <div className="flex justify-end gap-8">
        {state.check ? (
          <>
            <button type="button" className="nx-btn-secondary" disabled={pending} onClick={check}>
              Check page details
            </button>
            <Link href={`/pages/${page.id}`} target="_blank" rel="noopener noreferrer">
              Open current page
            </Link>
          </>
        ) : (
          <button type="submit" className="nx-btn-primary" disabled={pending}>
            {pending ? 'Saving…' : 'Save changes'}
          </button>
        )}
        {state.saved && (
          <button
            type="button"
            className="nx-btn-secondary"
            onClick={() => window.location.reload()}
          >
            Refresh page header
          </button>
        )}
      </div>
    </form>
  );
}
