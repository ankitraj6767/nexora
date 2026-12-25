'use client';

import { useId, useRef, useState, useTransition } from 'react';
import { verifyCurrentStepUpScope } from '../security/step-up-actions';
import type { MuteScope, MutedKeywordView } from '@/lib/types';
import { absoluteTime } from '@/lib/format';
import { useLocale } from '@/i18n/client';
import type { MessageKey } from '@/i18n/translate';
import { muteKeyword, unmuteKeyword } from '../safety-actions';

/** `MutedKeywordMatcher.MAX_KEYWORDS` and `MAX_KEYWORD_LENGTH`. Stated in the copy; the server enforces them. */
const MAX_KEYWORDS = 100;
const MAX_LENGTH = 80;

const SCOPES: { value: MuteScope; label: MessageKey }[] = [
  { value: 'ALL', label: 'settings.mutedWordsPage.scope.ALL' },
  { value: 'FEED', label: 'settings.mutedWordsPage.scope.FEED' },
  { value: 'NOTIFICATIONS', label: 'settings.mutedWordsPage.scope.NOTIFICATIONS' },
];

/** `0` is open-ended: no `days` is sent. */
const DURATIONS: { days: number; label: MessageKey }[] = [
  { days: 0, label: 'settings.mutedWordsPage.duration.forever' },
  { days: 1, label: 'settings.mutedWordsPage.duration.day' },
  { days: 7, label: 'settings.mutedWordsPage.duration.week' },
  { days: 30, label: 'settings.mutedWordsPage.duration.month' },
];

type KeywordDraft = { text: string; scope: MuteScope; days: number };

/**
 * Adds and removes muted words.
 *
 * Not optimistic. The server normalises what was typed ("Café" is stored as "cafe"), so the row to show is the one it returns; and adding can be refused for the cap, so a row drawn early
 * would have to be taken back.
 */
export function MutedWordsManager({
  initial,
  userId,
  binding,
}: {
  initial: MutedKeywordView[];
  userId: string;
  binding: string;
}) {
  const { t, formatLocale } = useLocale();
  const ids = useId();
  const [keywords, setKeywords] = useState(initial);
  const [draft, setDraft] = useState<KeywordDraft>({ text: '', scope: 'ALL', days: 0 });
  const { text, scope, days } = draft;
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const sending = useRef(false);
  const retiredRef = useRef(false);
  const [retired, setRetired] = useState(false);
  const retire = () => {
    retiredRef.current = true;
    setRetired(true);
    setError(t('settings.mutedWordsPage.errors.unconfirmed'));
  };

  /** The field code in the reader's language, with the server's own sentence for anything unmapped. */
  function describe(code: string | undefined, fallback: string | undefined): string {
    switch (code) {
      case 'REQUIRED':
        return t('settings.mutedWordsPage.errors.REQUIRED');
      case 'TOO_LONG':
        return t('settings.mutedWordsPage.errors.TOO_LONG', { max: MAX_LENGTH });
      case 'TOO_MANY':
        return t('settings.mutedWordsPage.errors.TOO_MANY', { max: MAX_KEYWORDS });
      default:
        return fallback ?? t('settings.mutedWordsPage.errors.generic');
    }
  }

  function editDraft(change: Partial<KeywordDraft>) {
    setDraft((current) => ({ ...current, ...change }));
  }

  function add(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending.current || retiredRef.current || text.trim() === '') return;
    sending.current = true;
    setError(null);
    setNotice(null);
    startTransition(async () => {
      try {
        const result = await muteKeyword(userId, binding, keywords, text, scope, days || undefined);
        const muted = result.muted;
        if (!result.ok || !muted || !result.keywords) {
          if (result.code === 'MUTE_REVIEW' || result.ok) retire();
          else setError(describe(result.code, result.error));
          return;
        }
        if (!(await verifyCurrentStepUpScope(userId, binding)).ok) {
          retire();
          return;
        }
        setKeywords(result.keywords);
        setDraft((current) =>
          current.text === text && current.scope === scope && current.days === days
            ? { ...current, text: '' }
            : current,
        );
        setNotice(t('settings.mutedWordsPage.added', { keyword: muted.keyword }));
      } catch {
        retire();
      } finally {
        sending.current = false;
      }
    });
  }
  function remove(keyword: string) {
    if (sending.current || retiredRef.current) return;
    const expected = keywords.find((row) => row.keyword === keyword);
    if (!expected) {
      retire();
      return;
    }
    sending.current = true;
    setError(null);
    setNotice(null);
    setRemoving(keyword);
    startTransition(async () => {
      try {
        const result = await unmuteKeyword(userId, binding, expected);
        if (!result.ok || !result.keywords) {
          if (result.code === 'MUTE_REVIEW' || result.ok) retire();
          else setError(describe(result.code, result.error));
          return;
        }
        if (!(await verifyCurrentStepUpScope(userId, binding)).ok) {
          retire();
          return;
        }
        setKeywords(result.keywords);
        setNotice(t('settings.mutedWordsPage.removed', { keyword }));
      } catch {
        retire();
      } finally {
        sending.current = false;
        setRemoving(null);
      }
    });
  }

  function scopeLabel(value: MuteScope): string {
    const match = SCOPES.find((candidate) => candidate.value === value);
    return match ? t(match.label) : value;
  }

  return (
    <div className="space-y-16">
      <form onSubmit={add} className="nx-card space-y-12 p-16" noValidate>
        <div>
          <label htmlFor={`${ids}-keyword`} className="block text-sm font-semibold text-text">
            {t('settings.mutedWordsPage.addLabel')}
          </label>
          <p id={`${ids}-hint`} className="mt-2 text-xs text-text-muted">
            {t('settings.mutedWordsPage.addHint', { max: MAX_KEYWORDS, length: MAX_LENGTH })}
          </p>
          <input
            id={`${ids}-keyword`}
            type="text"
            disabled={retired}
            value={text}
            onChange={(event) => editDraft({ text: event.target.value })}
            placeholder={t('settings.mutedWordsPage.addPlaceholder')}
            aria-describedby={`${ids}-hint${error ? ` ${ids}-error` : ''}`}
            aria-invalid={error ? true : undefined}
            autoComplete="off"
            className="nx-input mt-8"
          />
        </div>

        <div className="flex flex-wrap gap-12">
          <div>
            <label htmlFor={`${ids}-scope`} className="block text-xs font-medium text-text">
              {t('settings.mutedWordsPage.scopeLabel')}
            </label>
            <select
              id={`${ids}-scope`}
              disabled={retired}
              value={scope}
              onChange={(event) => {
                const next = SCOPES.find((candidate) => candidate.value === event.target.value);
                if (next) {
                  editDraft({ scope: next.value });
                }
              }}
              className="nx-input mt-4"
            >
              {SCOPES.map((candidate) => (
                <option key={candidate.value} value={candidate.value}>
                  {t(candidate.label)}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor={`${ids}-duration`} className="block text-xs font-medium text-text">
              {t('settings.mutedWordsPage.durationLabel')}
            </label>
            <select
              id={`${ids}-duration`}
              disabled={retired}
              value={days}
              onChange={(event) => editDraft({ days: Number(event.target.value) })}
              className="nx-input mt-4"
            >
              {DURATIONS.map((candidate) => (
                <option key={candidate.days} value={candidate.days}>
                  {t(candidate.label)}
                </option>
              ))}
            </select>
          </div>
        </div>

        {error ? (
          <p id={`${ids}-error`} role="alert" className="text-sm text-danger">
            {error}
          </p>
        ) : null}

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={isPending || retired || text.trim() === ''}
            className="nx-btn-primary px-20"
          >
            <span aria-live="polite">
              {isPending && removing === null
                ? t('settings.mutedWordsPage.adding')
                : t('settings.mutedWordsPage.add')}
            </span>
          </button>
        </div>
      </form>

      {notice ? (
        <p aria-live="polite" className="text-sm text-text-muted">
          {notice}
        </p>
      ) : null}

      {retired ? (
        <div className="space-y-8">
          <p className="text-sm font-semibold">{t('settings.mutedWordsPage.lastKnown')}</p>
          <button
            type="button"
            className="nx-btn-secondary"
            onClick={() => window.location.reload()}
          >
            {t('common.retry')}
          </button>
        </div>
      ) : null}

      {keywords.length === 0 ? (
        <div className="nx-card p-32 text-center">
          <h2 className="text-lg">{t('settings.mutedWordsPage.empty')}</h2>
          <p className="mx-auto mt-8 max-w-prose text-sm text-text-muted">
            {t('settings.mutedWordsPage.emptyBody')}
          </p>
        </div>
      ) : (
        <section aria-labelledby={`${ids}-list`}>
          <h2 id={`${ids}-list`} className="mb-8 text-sm font-semibold text-text">
            {t('settings.mutedWordsPage.count', { count: keywords.length, max: MAX_KEYWORDS })}
          </h2>
          <ul className="nx-card divide-y divide-border">
            {keywords.map((keyword) => (
              <li
                key={keyword.keyword}
                className="flex items-center justify-between gap-12 p-12 ps-16"
              >
                <span className="min-w-0">
                  <span className="block truncate text-sm font-semibold text-text">
                    {keyword.keyword}
                  </span>
                  <span className="mt-2 block text-xs text-text-muted">
                    {scopeLabel(keyword.scope)}
                    {' · '}
                    {keyword.expiresAt
                      ? t('settings.mutedWordsPage.until', {
                          time: absoluteTime(keyword.expiresAt, formatLocale),
                        })
                      : t('settings.mutedWordsPage.forever')}
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() => remove(keyword.keyword)}
                  disabled={isPending || retired}
                  aria-label={t('settings.mutedWordsPage.removeLabel', {
                    keyword: keyword.keyword,
                  })}
                  className="nx-btn-secondary shrink-0 px-12 text-xs"
                >
                  <span aria-live="polite">
                    {removing === keyword.keyword
                      ? t('settings.mutedWordsPage.removing')
                      : t('settings.mutedWordsPage.remove')}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
