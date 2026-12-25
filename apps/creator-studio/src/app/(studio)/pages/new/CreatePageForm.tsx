'use client';

import { useRef, useState } from 'react';
import Link from 'next/link';
import { createPage, checkCreatedPage, type PageFormState } from '../actions';

/**
 * The create-page form.
 *
 * Client-side because it derives a suggested slug from the name as the user types — a small courtesy
 * the server cannot do. The slug field stays editable and, once the user edits it directly, the
 * auto-suggestion stops overwriting their choice. An exact receipt is shown before the creator opens
 * their new draft.
 */
export function CreatePageForm() {
  const [state, setState] = useState<PageFormState>({});
  const [pending, setPending] = useState(false);
  const [category, setCategory] = useState('');
  const [description, setDescription] = useState('');
  const gate = useRef(false);
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [slugTouched, setSlugTouched] = useState(false);

  function slugify(value: string): string {
    return value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60);
  }

  async function submit(check = false) {
    if (gate.current || state.saved || (!check && state.check)) return;
    gate.current = true;
    setPending(true);
    try {
      setState(
        await (check ? checkCreatedPage : createPage)({ name, slug, category, description }),
      );
    } catch {
      setState({
        error: 'The new page could not be confirmed. Check its address before trying again.',
        check: true,
      });
    } finally {
      gate.current = false;
      setPending(false);
    }
  }
  if (state.saved)
    return (
      <section className="nx-card space-y-12 p-24">
        <p role="status" className="text-success">
          Draft page created.
        </p>
        <Link href={`/pages/${state.saved.id}`} className="nx-btn-primary">
          Open draft page
        </Link>
      </section>
    );

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
      className="nx-card space-y-16 p-24"
      noValidate
    >
      {state.error ? (
        <p role="alert" className="rounded-md bg-danger-subtle px-12 py-8 text-sm text-danger">
          {state.error}
        </p>
      ) : null}

      <div>
        <label htmlFor="name" className="nx-label">
          Page name
        </label>
        <input
          id="name"
          name="name"
          className="nx-input"
          value={name}
          disabled={pending || Boolean(state.check)}
          onChange={(event) => {
            setName(event.target.value);
            if (!slugTouched) {
              setSlug(slugify(event.target.value));
            }
          }}
          required
        />
        {state.fieldErrors?.name ? (
          <p className="mt-4 text-xs text-danger">{state.fieldErrors.name}</p>
        ) : null}
      </div>

      <div>
        <label htmlFor="slug" className="nx-label">
          Address
        </label>
        <div className="flex items-center gap-4">
          <span className="text-sm text-text-subtle">/</span>
          <input
            id="slug"
            name="slug"
            className="nx-input"
            value={slug}
            disabled={pending || Boolean(state.check)}
            onChange={(event) => {
              setSlugTouched(true);
              setSlug(slugify(event.target.value));
            }}
            required
          />
        </div>
        <p className="mt-4 text-xs text-text-subtle">
          Lowercase letters, numbers and hyphens. This is how people link to your page and cannot be
          changed later.
        </p>
        {state.fieldErrors?.slug ? (
          <p className="mt-4 text-xs text-danger">{state.fieldErrors.slug}</p>
        ) : null}
      </div>

      <div>
        <label htmlFor="category" className="nx-label">
          Category
        </label>
        <input
          id="category"
          name="category"
          className="nx-input"
          list="page-categories"
          placeholder="e.g. Musician, Restaurant, Nonprofit"
          value={category}
          disabled={pending || Boolean(state.check)}
          onChange={(event) => setCategory(event.target.value)}
          required
        />
        <datalist id="page-categories">
          <option value="Musician" />
          <option value="Artist" />
          <option value="Creator" />
          <option value="Restaurant" />
          <option value="Retail" />
          <option value="Nonprofit" />
          <option value="Public figure" />
          <option value="Brand" />
        </datalist>
        {state.fieldErrors?.category ? (
          <p className="mt-4 text-xs text-danger">{state.fieldErrors.category}</p>
        ) : null}
      </div>

      <div>
        <label htmlFor="description" className="nx-label">
          Description <span className="font-normal text-text-subtle">(optional)</span>
        </label>
        <textarea
          id="description"
          name="description"
          rows={3}
          className="nx-input resize-y"
          value={description}
          disabled={pending || Boolean(state.check)}
          onChange={(event) => setDescription(event.target.value)}
        />
      </div>

      <div className="flex justify-end">
        {state.check ? (
          <>
            <button
              type="button"
              className="nx-btn-secondary"
              disabled={pending}
              onClick={() => submit(true)}
            >
              Check page address
            </button>
            <Link href="/pages" target="_blank" rel="noopener noreferrer" className="nx-btn-ghost">
              Review my pages
            </Link>
          </>
        ) : (
          <button type="submit" className="nx-btn-primary" disabled={pending}>
            {pending ? 'Creating…' : 'Create page'}
          </button>
        )}
      </div>
    </form>
  );
}
