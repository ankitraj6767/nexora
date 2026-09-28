'use client';

import { useActionState, useState } from 'react';
import { useT } from '@/i18n/client';
import { createPage, type CreatePageState } from '../../pages-actions';

/**
 * Create a page.
 *
 * Client-side so the slug can be suggested from the name as the user types, stopping once they edit
 * the slug directly. The submit is a Server Action; on success it redirects to the new page, so there
 * is no success branch to render here. No `autoFocus` — outside the auth screens the accessibility
 * rule forbids it, and this is a content page.
 */
export function CreatePageForm() {
  const t = useT();
  const [state, action, pending] = useActionState<CreatePageState, FormData>(createPage, {});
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

  return (
    <form action={action} className="nx-card space-y-16 p-16" noValidate>
      {state.error ? (
        <p role="alert" className="rounded-md bg-danger-subtle px-12 py-8 text-sm text-danger">
          {state.error}
        </p>
      ) : null}

      <div>
        <label htmlFor="name" className="nx-label">
          {t('pages.form.name')}
        </label>
        <input
          id="name"
          name="name"
          className="nx-input"
          value={name}
          onChange={(event) => {
            setName(event.target.value);
            if (!slugTouched) setSlug(slugify(event.target.value));
          }}
          required
        />
        {state.fieldErrors?.name ? (
          <p className="mt-4 text-xs text-danger">{state.fieldErrors.name}</p>
        ) : null}
      </div>

      <div>
        <label htmlFor="slug" className="nx-label">
          {t('pages.form.address')}
        </label>
        <div className="flex items-center gap-4">
          <span className="text-sm text-text-subtle">/</span>
          <input
            id="slug"
            name="slug"
            className="nx-input"
            value={slug}
            onChange={(event) => {
              setSlugTouched(true);
              setSlug(slugify(event.target.value));
            }}
            required
          />
        </div>
        <p className="mt-4 text-xs text-text-subtle">{t('pages.form.addressHint')}</p>
        {state.fieldErrors?.slug ? (
          <p className="mt-4 text-xs text-danger">{state.fieldErrors.slug}</p>
        ) : null}
      </div>

      <div>
        <label htmlFor="category" className="nx-label">
          {t('pages.form.category')}
        </label>
        <input
          id="category"
          name="category"
          className="nx-input"
          list="page-categories"
          placeholder={t('pages.form.categoryPlaceholder')}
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
          {t('pages.form.description')}{' '}
          <span className="font-normal text-text-subtle">{t('pages.form.optional')}</span>
        </label>
        <textarea id="description" name="description" rows={3} className="nx-input resize-y" />
      </div>

      <div className="flex justify-end">
        <button type="submit" className="nx-btn-primary" disabled={pending}>
          {pending ? t('pages.form.creating') : t('pages.form.submit')}
        </button>
      </div>
    </form>
  );
}
