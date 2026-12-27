'use client';

import { useEffect, useRef, useState } from 'react';
import { useReactionViewer } from '@/app/_post/reactions';
import {
  confirmedPageSettingsValues,
  requestedPageSettingsPatch,
  type PageSettingsValues,
  type PageSettingField,
} from '@/lib/page-settings-receipt';
import Link from 'next/link';
import { useT } from '@/i18n/client';
import type { PageView } from '@/lib/types';
import {
  PAGE_ADDRESS_MAX,
  PAGE_CTA_LABELS,
  PAGE_CTA_TYPES,
  PAGE_EMAIL_MAX,
  PAGE_PHONE_MAX,
  PAGE_URL_MAX,
  ctaNeedsUrl,
  isPageCtaType,
} from '@/lib/page-contact';
import { updatePageSettings, type EditPageState } from '../page-manage-actions';

type Field = PageSettingField;

/** Lengths from `PageEntity` / `PageController.UpdatePageRequest`. */
const NAME_MAX = 120;
const CATEGORY_MAX = 48;
const DESCRIPTION_MAX = 2000;

/**
 * The page settings form.
 *
 * <h2>Controlled inputs, deliberately</h2>
 * A form action resets uncontrolled inputs when it completes, and a refused save must not throw away what the
 * admin typed. So every field is state, seeded from the page.
 *
 * <h2>Checked here, decided by the server</h2>
 * The same rules the server applies (https-only button links, phone shape, the Call/Email buttons needing a
 * contact detail) run before submit so the common mistakes are reported beside the field. The server re-checks
 * everything, and its field errors are mapped back onto the same inputs.
 */
export function EditPageForm({
  page,
  viewerId,
  initialValues,
}: {
  page: PageView;
  viewerId: string;
  initialValues: PageSettingsValues;
}) {
  const t = useT(),
    active = useReactionViewer();
  const initial = useRef({ pageId: page.id, viewerId }),
    retired = useRef(false),
    mounted = useRef(false),
    lock = useRef(false);
  if (
    active !== viewerId ||
    initial.current.pageId !== page.id ||
    initial.current.viewerId !== viewerId
  )
    retired.current = true;
  const [ready, setReady] = useState(false);
  useEffect(() => {
    mounted.current = true;
    setReady(true);
    return () => {
      mounted.current = false;
    };
  }, []);
  const [state, setState] = useState<EditPageState>({});
  const [baseline, setBaseline] = useState<PageSettingsValues>(initialValues);
  const [values, setValues] = useState<PageSettingsValues>(initialValues);
  const [dirty, setDirty] = useState(false),
    [pending, setPending] = useState(false),
    [unconfirmed, setUnconfirmed] = useState(false),
    [scopeChanged, setScopeChanged] = useState(false);
  const frozen = !ready || pending || unconfirmed || scopeChanged || retired.current;
  const ctaType = isPageCtaType(values.ctaType) ? values.ctaType : null;
  const showUrl = ctaType !== null && ctaNeedsUrl(ctaType);
  if (retired.current) return null;
  if (scopeChanged)
    return (
      <div role="alert" className="nx-card space-y-8 p-16">
        <p>{t('pages.edit.scopeChanged')}</p>
        <a
          href={`/pages/${page.id}/edit`}
          target="_blank"
          rel="noreferrer"
          className="nx-focusable underline"
        >
          {t('pages.edit.reviewSettings')}
        </a>
      </div>
    );
  function set(name: Field, value: string) {
    if (frozen || lock.current) return;
    setValues((current) => ({ ...current, [name]: value }));
    setState({});
    setDirty(true);
  }
  function submit() {
    if (frozen || lock.current || !dirty) return;
    lock.current = true;
    setPending(true);
    setState({});
    const captured = { ...values },
      expected = { ...baseline };
    void (async () => {
      try {
        const result = await updatePageSettings(page.id, viewerId, page.slug, expected, captured);
        if (!mounted.current || retired.current) return;
        const patch = requestedPageSettingsPatch(expected, captured);
        if (
          result.saved &&
          patch &&
          Object.keys(patch).length > 0 &&
          confirmedPageSettingsValues(result.values, patch)
        ) {
          setBaseline(result.values);
          setValues(result.values);
          setDirty(false);
          setState(result);
          lock.current = false;
        } else if (
          result.code === 'PAGE_EDIT_NO_CHANGES' &&
          patch &&
          Object.keys(patch).length === 0 &&
          confirmedPageSettingsValues(result.values, {})
        ) {
          setBaseline(result.values);
          setValues(result.values);
          setDirty(false);
          setState(result);
          lock.current = false;
        } else if (result.code === 'PAGE_EDIT_SCOPE_CHANGED') setScopeChanged(true);
        else if (
          result.saved ||
          result.code === 'PAGE_EDIT_NO_CHANGES' ||
          result.code === 'PAGE_EDIT_UNCONFIRMED' ||
          result.code === 'PAGE_EDIT_CONFLICT'
        )
          setUnconfirmed(true);
        else {
          setState(result);
          lock.current = false;
        }
      } catch {
        if (mounted.current && !retired.current) setUnconfirmed(true);
      } finally {
        if (mounted.current && !retired.current) setPending(false);
      }
    })();
  }
  const errorFor = (name: Field): string | undefined => state.fieldErrors?.[name];

  function input(
    name: Field,
    label: string,
    options: {
      type?: string;
      maxLength: number;
      hint?: string;
      required?: boolean;
      autoComplete?: string;
      inputMode?: 'tel' | 'email' | 'url';
    },
  ) {
    const error = errorFor(name);
    const hintId = options.hint ? `${name}-hint` : undefined;
    const errorId = error ? `${name}-error` : undefined;
    return (
      <div>
        <label htmlFor={name} className="nx-label">
          {label}
          {options.required ? null : (
            <>
              {' '}
              <span className="font-normal text-text-subtle">{t('pages.form.optional')}</span>
            </>
          )}
        </label>
        <input
          id={name}
          name={name}
          type={options.type ?? 'text'}
          className="nx-input"
          value={values[name]}
          maxLength={options.maxLength}
          onChange={(event) => set(name, event.target.value)}
          required={options.required}
          autoComplete={options.autoComplete ?? 'off'}
          inputMode={options.inputMode}
          aria-invalid={error ? true : undefined}
          aria-describedby={[hintId, errorId].filter(Boolean).join(' ') || undefined}
        />
        {options.hint ? (
          <p id={hintId} className="mt-4 text-xs text-text-subtle">
            {options.hint}
          </p>
        ) : null}
        {error ? (
          <p id={errorId} role="alert" className="mt-4 text-xs text-danger">
            {error}
          </p>
        ) : null}
      </div>
    );
  }

  const ctaTypeError = errorFor('ctaType');
  const descriptionError = errorFor('description');

  return (
    <form
      noValidate
      className="space-y-16"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      {state.error ? (
        <p role="alert" className="rounded-md bg-danger-subtle px-12 py-8 text-sm text-danger">
          {state.error}
        </p>
      ) : null}
      {unconfirmed ? (
        <div role="alert" className="nx-card space-y-8 p-12">
          <p className="text-sm text-danger">{t('pages.edit.saveUnconfirmed')}</p>
          <a
            href={`/pages/${page.id}/edit`}
            target="_blank"
            rel="noreferrer"
            className="nx-focusable text-sm underline"
          >
            {t('pages.edit.reviewSettings')}
          </a>
        </div>
      ) : null}
      {state.code === 'PAGE_EDIT_NO_CHANGES' && !dirty ? (
        <p role="status">{t('pages.edit.noChanges')}</p>
      ) : null}
      {state.saved && !dirty ? (
        <p aria-live="polite" className="rounded-md bg-accent-subtle px-12 py-8 text-sm text-text">
          {t('pages.edit.saved')}{' '}
          <a href={`/pages/${page.id}`} className="nx-focusable rounded-sm underline">
            {t('pages.edit.viewPage')}
          </a>
        </p>
      ) : null}

      <fieldset disabled={frozen} className="nx-card space-y-16 p-16">
        <legend className="sr-only">{t('pages.edit.basicsHeading')}</legend>
        {input('name', t('pages.form.name'), { maxLength: NAME_MAX, required: true })}
        {input('category', t('pages.form.category'), { maxLength: CATEGORY_MAX, required: true })}
        <div>
          <label htmlFor="description" className="nx-label">
            {t('pages.form.description')}{' '}
            <span className="font-normal text-text-subtle">{t('pages.form.optional')}</span>
          </label>
          <textarea
            id="description"
            name="description"
            rows={4}
            maxLength={DESCRIPTION_MAX}
            className="nx-input resize-y"
            value={values.description}
            onChange={(event) => set('description', event.target.value)}
            aria-invalid={descriptionError ? true : undefined}
            aria-describedby={descriptionError ? 'description-error' : undefined}
          />
          {descriptionError ? (
            <p id="description-error" role="alert" className="mt-4 text-xs text-danger">
              {descriptionError}
            </p>
          ) : null}
        </div>
      </fieldset>

      <fieldset disabled={frozen} className="nx-card space-y-16 p-16">
        <legend className="px-4 text-base font-semibold text-text">
          {t('pages.edit.contactHeading')}
        </legend>
        <p className="text-xs text-text-subtle">{t('pages.edit.contactHint')}</p>
        {input('contactPhone', t('pages.contactCard.phone'), {
          type: 'tel',
          maxLength: PAGE_PHONE_MAX,
          hint: t('pages.edit.phoneHint'),
          autoComplete: 'tel',
          inputMode: 'tel',
        })}
        {input('contactEmail', t('pages.contactCard.email'), {
          type: 'email',
          maxLength: PAGE_EMAIL_MAX,
          autoComplete: 'email',
          inputMode: 'email',
        })}
        {input('contactAddress', t('pages.contactCard.address'), {
          maxLength: PAGE_ADDRESS_MAX,
          autoComplete: 'street-address',
        })}
        {input('websiteUrl', t('pages.contactCard.website'), {
          type: 'url',
          maxLength: PAGE_URL_MAX,
          hint: t('pages.edit.websiteHint'),
          autoComplete: 'url',
          inputMode: 'url',
        })}
      </fieldset>

      <fieldset disabled={frozen} className="nx-card space-y-16 p-16">
        <legend className="px-4 text-base font-semibold text-text">
          {t('pages.edit.ctaHeading')}
        </legend>
        <p className="text-xs text-text-subtle">{t('pages.edit.ctaHint')}</p>
        <div>
          <label htmlFor="ctaType" className="nx-label">
            {t('pages.edit.ctaType')}
          </label>
          <select
            id="ctaType"
            name="ctaType"
            className="nx-input"
            value={values.ctaType}
            onChange={(event) => set('ctaType', event.target.value)}
            aria-invalid={ctaTypeError ? true : undefined}
            aria-describedby={ctaTypeError ? 'ctaType-error ctaType-hint' : 'ctaType-hint'}
          >
            <option value="">{t('pages.edit.ctaNone')}</option>
            {PAGE_CTA_TYPES.map((type) => (
              <option key={type} value={type}>
                {t(PAGE_CTA_LABELS[type])}
              </option>
            ))}
          </select>
          <p id="ctaType-hint" className="mt-4 text-xs text-text-subtle">
            {ctaType === 'CALL'
              ? t('pages.edit.ctaCallHint')
              : ctaType === 'EMAIL'
                ? t('pages.edit.ctaEmailHint')
                : ctaType
                  ? t('pages.edit.ctaUrlHint')
                  : t('pages.edit.ctaNoneHint')}
          </p>
          {ctaTypeError ? (
            <p id="ctaType-error" role="alert" className="mt-4 text-xs text-danger">
              {ctaTypeError}
            </p>
          ) : null}
        </div>
        {showUrl
          ? input('ctaUrl', t('pages.edit.ctaUrl'), {
              type: 'url',
              maxLength: PAGE_URL_MAX,
              required: true,
              inputMode: 'url',
            })
          : null}
      </fieldset>

      <div className="flex items-center justify-end gap-8">
        <Link href={`/pages/${page.id}`} className="nx-btn-ghost px-12">
          {t('common.cancel')}
        </Link>
        <button type="submit" className="nx-btn-primary" disabled={frozen || !dirty}>
          {pending ? t('common.saving') : t('pages.edit.save')}
        </button>
      </div>
    </form>
  );
}
