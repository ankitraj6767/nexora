'use client';

import { useActionState, useState } from 'react';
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
  isValidContactEmail,
  isValidContactPhone,
  isValidCtaUrl,
  isValidWebsiteUrl,
} from '@/lib/page-contact';
import { updatePageSettings, type EditPageState } from '../page-manage-actions';

type Field =
  | 'name'
  | 'category'
  | 'description'
  | 'contactPhone'
  | 'contactEmail'
  | 'contactAddress'
  | 'websiteUrl'
  | 'ctaType'
  | 'ctaUrl';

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
export function EditPageForm({ page }: { page: PageView }) {
  const t = useT();
  const [state, action, pending] = useActionState<EditPageState, FormData>(
    updatePageSettings.bind(null, page.id),
    {},
  );
  const [values, setValues] = useState<Record<Field, string>>({
    name: page.name,
    category: page.category,
    description: page.description ?? '',
    contactPhone: page.contactPhone ?? '',
    contactEmail: page.contactEmail ?? '',
    contactAddress: page.contactAddress ?? '',
    websiteUrl: page.websiteUrl ?? '',
    ctaType: isPageCtaType(page.ctaType) ? page.ctaType : '',
    ctaUrl: page.ctaUrl ?? '',
  });
  const [clientErrors, setClientErrors] = useState<Partial<Record<Field, string>>>({});
  const [dirty, setDirty] = useState(false);

  const ctaType = isPageCtaType(values.ctaType) ? values.ctaType : null;
  const showUrl = ctaType !== null && ctaNeedsUrl(ctaType);

  function set(name: Field, value: string) {
    setValues((current) => ({ ...current, [name]: value }));
    setClientErrors((current) => ({ ...current, [name]: undefined }));
    setDirty(true);
  }

  function validate(): Partial<Record<Field, string>> {
    const errors: Partial<Record<Field, string>> = {};
    const v = Object.fromEntries(
      Object.entries(values).map(([key, value]) => [key, value.trim()]),
    ) as Record<Field, string>;
    if (!v.name) errors.name = t('pages.edit.errors.nameRequired');
    if (!v.category) errors.category = t('pages.edit.errors.categoryRequired');
    if (v.contactPhone && !isValidContactPhone(v.contactPhone)) {
      errors.contactPhone = t('pages.edit.errors.invalidPhone');
    }
    if (v.contactEmail && !isValidContactEmail(v.contactEmail)) {
      errors.contactEmail = t('pages.edit.errors.invalidEmail');
    }
    if (v.contactAddress.length > PAGE_ADDRESS_MAX) {
      errors.contactAddress = t('pages.edit.errors.addressTooLong');
    }
    if (v.websiteUrl && !isValidWebsiteUrl(v.websiteUrl)) {
      errors.websiteUrl = t('pages.edit.errors.invalidWebsite');
    }
    if (ctaType && ctaNeedsUrl(ctaType)) {
      if (!v.ctaUrl) errors.ctaUrl = t('pages.edit.errors.ctaUrlRequired');
      else if (!isValidCtaUrl(v.ctaUrl)) errors.ctaUrl = t('pages.edit.errors.invalidCtaUrl');
    } else if (ctaType === 'CALL' && !v.contactPhone) {
      errors.ctaType = t('pages.edit.errors.needsPhone');
    } else if (ctaType === 'EMAIL' && !v.contactEmail) {
      errors.ctaType = t('pages.edit.errors.needsEmail');
    }
    return errors;
  }

  // A client error is fresher than a server one for the same field; the server's stands until the field changes.
  const errorFor = (name: Field): string | undefined =>
    clientErrors[name] ?? (dirty ? undefined : state.fieldErrors?.[name]);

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
      action={action}
      noValidate
      className="space-y-16"
      onSubmit={(event) => {
        const errors = validate();
        if (Object.keys(errors).length > 0) {
          event.preventDefault();
          setClientErrors(errors);
          return;
        }
        setClientErrors({});
        setDirty(false);
      }}
    >
      {state.error ? (
        <p role="alert" className="rounded-md bg-danger-subtle px-12 py-8 text-sm text-danger">
          {state.error}
        </p>
      ) : null}
      {state.saved && !dirty ? (
        <p aria-live="polite" className="rounded-md bg-accent-subtle px-12 py-8 text-sm text-text">
          {t('pages.edit.saved')}{' '}
          <Link href={`/pages/${page.id}`} className="nx-focusable rounded-sm underline">
            {t('pages.edit.viewPage')}
          </Link>
        </p>
      ) : null}

      <fieldset className="nx-card space-y-16 p-16">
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

      <fieldset className="nx-card space-y-16 p-16">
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

      <fieldset className="nx-card space-y-16 p-16">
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
        <button type="submit" className="nx-btn-primary" disabled={pending}>
          {pending ? t('common.saving') : t('pages.edit.save')}
        </button>
      </div>
    </form>
  );
}
