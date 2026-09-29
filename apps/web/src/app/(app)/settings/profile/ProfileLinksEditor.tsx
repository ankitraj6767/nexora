'use client';

import { useId } from 'react';

import { useT } from '@/i18n/client';
import type { MessageKey } from '@/i18n/translate';
import { moveItem } from '@/lib/content-languages';
import {
  LINK_LABEL_MAX,
  LINK_URL_MAX,
  MAX_PROFILE_LINKS,
  linkProblems,
  linksToSave,
  type LinkProblem,
} from '@/lib/profile-links';
import type { ProfileLink } from '@/lib/types';

const PROBLEM: Record<LinkProblem, MessageKey> = {
  required: 'settings.profilePage.links.problem.required',
  invalid: 'settings.profilePage.links.problem.invalid',
  duplicate: 'settings.profilePage.links.problem.duplicate',
  labelTooLong: 'settings.profilePage.links.problem.labelTooLong',
};

/**
 * The links editor (V1074): up to five rows of address + optional label, which can be added, removed and moved.
 *
 * Controlled by the form, and submitted as one hidden `links` field holding the JSON the PATCH sends
 * ({@link linksToSave}), so the server action reads one value rather than reassembling rows from indexed inputs.
 * Problems are the server's rules run locally ({@link linkProblems}) and shown under the row they belong to; the
 * form refuses to submit while any remain. Every control is a real button with the row named in its label.
 */
export function ProfileLinksEditor({
  links,
  onChange,
  serverError,
}: {
  links: ProfileLink[];
  onChange: (next: ProfileLink[]) => void;
  /** A refusal the server named on `links…`, shown under the section. */
  serverError?: string;
}) {
  const t = useT();
  const id = useId();
  const problems = linkProblems(links);
  const full = links.length >= MAX_PROFILE_LINKS;

  const update = (index: number, patch: Partial<ProfileLink>) =>
    onChange(links.map((link, i) => (i === index ? { ...link, ...patch } : link)));

  return (
    <fieldset className="space-y-12" aria-describedby={`${id}-help`}>
      <legend className="nx-label">{t('settings.profilePage.links.title')}</legend>
      <p id={`${id}-help`} className="text-xs text-text-muted">
        {t('settings.profilePage.links.help', { max: MAX_PROFILE_LINKS })}
      </p>
      <input type="hidden" name="links" value={JSON.stringify(linksToSave(links))} />

      {links.length === 0 ? (
        <p className="text-sm text-text-muted">{t('settings.profilePage.links.empty')}</p>
      ) : (
        <ol className="space-y-12">
          {links.map((link, index) => {
            const n = index + 1;
            const problem = problems[index];
            const errorId = `${id}-${index}-error`;
            return (
              // Index keys: rows have no identity of their own until saved, and moving a row moves its values.
              <li key={index} className="rounded-md border border-border p-12">
                <p className="text-xs font-medium text-text-muted">
                  {t('settings.profilePage.links.row', { n })}
                </p>
                <div className="mt-8 grid gap-8 sm:grid-cols-[2fr_1fr]">
                  <div>
                    <label htmlFor={`${id}-${index}-url`} className="text-xs text-text-muted">
                      {t('settings.profilePage.links.url')}
                    </label>
                    <input
                      id={`${id}-${index}-url`}
                      type="url"
                      inputMode="url"
                      autoComplete="url"
                      className="nx-input"
                      value={link.url}
                      maxLength={LINK_URL_MAX}
                      placeholder="https://"
                      onChange={(event) => update(index, { url: event.target.value })}
                      aria-invalid={problem && problem !== 'labelTooLong' ? true : undefined}
                      aria-describedby={problem ? errorId : undefined}
                    />
                  </div>
                  <div>
                    <label htmlFor={`${id}-${index}-label`} className="text-xs text-text-muted">
                      {t('settings.profilePage.links.label')}
                    </label>
                    <input
                      id={`${id}-${index}-label`}
                      type="text"
                      className="nx-input"
                      value={link.label ?? ''}
                      onChange={(event) => update(index, { label: event.target.value })}
                      aria-invalid={problem === 'labelTooLong' ? true : undefined}
                      aria-describedby={problem ? errorId : undefined}
                    />
                  </div>
                </div>
                {problem ? (
                  <p id={errorId} className="mt-4 text-xs text-danger">
                    {t(PROBLEM[problem], { max: LINK_LABEL_MAX })}
                  </p>
                ) : null}
                <div className="mt-8 flex flex-wrap gap-8">
                  <button
                    type="button"
                    className="nx-btn-ghost min-h-[44px] px-12"
                    onClick={() => onChange(moveItem(links, index, -1))}
                    disabled={index === 0}
                    aria-label={t('settings.profilePage.links.moveUp', { n })}
                  >
                    <span aria-hidden="true">↑</span>
                  </button>
                  <button
                    type="button"
                    className="nx-btn-ghost min-h-[44px] px-12"
                    onClick={() => onChange(moveItem(links, index, 1))}
                    disabled={index === links.length - 1}
                    aria-label={t('settings.profilePage.links.moveDown', { n })}
                  >
                    <span aria-hidden="true">↓</span>
                  </button>
                  <button
                    type="button"
                    className="nx-btn-ghost min-h-[44px] px-12"
                    onClick={() => onChange(links.filter((_, i) => i !== index))}
                  >
                    {t('settings.profilePage.links.remove', { n })}
                  </button>
                </div>
              </li>
            );
          })}
        </ol>
      )}

      <div className="flex flex-wrap items-center gap-8">
        <button
          type="button"
          className="nx-btn-secondary min-h-[44px]"
          onClick={() => onChange([...links, { url: '', label: '' }])}
          disabled={full}
          aria-describedby={full ? `${id}-max` : undefined}
        >
          {t('settings.profilePage.links.add')}
        </button>
        {full ? (
          <span id={`${id}-max`} className="text-xs text-text-muted">
            {t('settings.profilePage.links.max', { max: MAX_PROFILE_LINKS })}
          </span>
        ) : null}
      </div>

      {serverError ? (
        <p role="alert" className="text-xs text-danger">
          {serverError}
        </p>
      ) : null}
    </fieldset>
  );
}

/** Whether the rows can be submitted as they stand. */
export function linksSubmittable(links: ProfileLink[]): boolean {
  return linkProblems(links).every((problem) => problem === undefined);
}
