'use client';
import { useEffect, useRef, useState } from 'react';
import { useT } from '@/i18n/client';
import { useReactionViewer } from '@/app/_post/reactions';
import { pageCreateId } from '@/lib/page-create-receipt';
import { createPage, type CreatePageState } from '../../pages-actions';

/** Current owner, immutable draft and exact receipt. Unknown creation never silently retries or redirects. */
export function CreatePageForm({ viewerId }: { viewerId: string }) {
  const t = useT(),
    active = useReactionViewer();
  const initial = useRef(viewerId),
    retired = useRef(false),
    mounted = useRef(false),
    lock = useRef(false);
  const [ready, setReady] = useState(false);
  if (active !== viewerId || initial.current !== viewerId) retired.current = true;
  useEffect(() => {
    mounted.current = true;
    setReady(true);
    return () => {
      mounted.current = false;
    };
  }, []);
  const [state, setState] = useState<CreatePageState | null>(null),
    [pending, setPending] = useState(false),
    [unknown, setUnknown] = useState(false),
    [confirmed, setConfirmed] = useState<string | null>(null);
  const [name, setName] = useState(''),
    [slug, setSlug] = useState(''),
    [category, setCategory] = useState(''),
    [description, setDescription] = useState(''),
    [slugTouched, setSlugTouched] = useState(false);
  const frozen = !ready || pending || unknown || confirmed !== null || retired.current;
  if (retired.current) return null;
  function slugify(value: string) {
    return value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60);
  }
  function submit() {
    if (frozen || lock.current) return;
    lock.current = true;
    setState(null);
    setPending(true);
    const draft = { name, slug, category, description };
    void (async () => {
      try {
        const result = await createPage(viewerId, draft);
        if (!mounted.current || retired.current) return;
        if (result.ok && pageCreateId(result.pageId)) {
          setConfirmed(result.pageId);
          try {
            window.location.assign(`/pages/${result.pageId}`);
          } catch {
            /* The exact draft is already created; link remains. */
          }
        } else if (
          result.ok ||
          ['PAGE_CREATE_UNCONFIRMED', 'PAGE_CREATE_SCOPE_CHANGED'].includes(result.code ?? '')
        )
          setUnknown(true);
        else {
          setState(result);
          lock.current = false;
        }
      } catch {
        if (mounted.current && !retired.current) setUnknown(true);
      } finally {
        if (mounted.current && !retired.current) setPending(false);
      }
    })();
  }
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
      className="nx-card space-y-16 p-16"
      noValidate
    >
      {state?.error || state?.code === 'PAGE_CREATE_INVALID' ? (
        <p role="alert" className="rounded-md bg-danger-subtle px-12 py-8 text-sm text-danger">
          {state.error ?? t('pages.form.invalidDraft')}
        </p>
      ) : null}
      {unknown ? (
        <div role="alert" className="space-y-8 rounded-md bg-danger-subtle p-12">
          <p className="text-sm text-danger">{t('pages.form.createUnconfirmed')}</p>
          <a
            href="/pages/managed"
            target="_blank"
            rel="noreferrer"
            className="nx-focusable text-sm underline"
          >
            {t('pages.form.reviewManaged')}
          </a>
        </div>
      ) : null}
      {confirmed ? (
        <div role="status" className="space-y-8">
          <p>{t('pages.form.draftCreated')}</p>
          <a href={`/pages/${confirmed}`} className="nx-btn-secondary">
            {t('pages.form.openDraft')}
          </a>
        </div>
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
          readOnly={frozen}
          onChange={(event) => {
            if (lock.current || frozen) return;
            setName(event.target.value);
            if (!slugTouched) setSlug(slugify(event.target.value));
          }}
          required
        />
        {state?.fieldErrors?.name ? (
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
            readOnly={frozen}
            onChange={(event) => {
              if (lock.current || frozen) return;
              setSlugTouched(true);
              setSlug(slugify(event.target.value));
            }}
            required
          />
        </div>
        <p className="mt-4 text-xs text-text-subtle">{t('pages.form.addressHint')}</p>
        {state?.fieldErrors?.slug ? (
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
          value={category}
          readOnly={frozen}
          onChange={(event) => {
            if (!lock.current && !frozen) setCategory(event.target.value);
          }}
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
        {state?.fieldErrors?.category ? (
          <p className="mt-4 text-xs text-danger">{state.fieldErrors.category}</p>
        ) : null}
      </div>
      <div>
        <label htmlFor="description" className="nx-label">
          {t('pages.form.description')}{' '}
          <span className="font-normal text-text-subtle">{t('pages.form.optional')}</span>
        </label>
        <textarea
          id="description"
          name="description"
          rows={3}
          className="nx-input resize-y"
          value={description}
          readOnly={frozen}
          onChange={(event) => {
            if (!lock.current && !frozen) setDescription(event.target.value);
          }}
        />
        {state?.fieldErrors?.description ? (
          <p className="mt-4 text-xs text-danger">{state.fieldErrors.description}</p>
        ) : null}
      </div>
      <div className="flex justify-end">
        <button type="submit" className="nx-btn-primary" disabled={frozen}>
          {pending ? t('pages.form.creating') : t('pages.form.submit')}
        </button>
      </div>
    </form>
  );
}
