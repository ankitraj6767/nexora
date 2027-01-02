'use client';
import { useEffect, useRef, useState } from 'react';
import { useT } from '@/i18n/client';
import { readCommentControls, saveCommentControls } from './actions';
import {
  LEVELS,
  changedControls,
  exactControls,
  level,
  matchesChanges,
  normalizedKeywords,
  reviewLevels,
} from './receipt';
import type { Changes, Controls, Level } from './receipt';
const PATH = '/settings/comment-controls';
type Phrase = { key: number; text: string };
type Mode = 'normal' | 'uncertain' | 'reviewed' | 'retired';
export function CommentControlsForm({
  initial,
  userId,
  binding,
}: {
  initial: Controls;
  userId: string;
  binding: string;
}) {
  const t = useT();
  const scope = userId + ':' + binding;
  const [baseline, setBaseline] = useState(initial);
  const [who, setWho] = useState(initial.whoCanComment),
    [hold, setHold] = useState(initial.holdForReviewFrom);
  const [phrases, setPhrases] = useState<Phrase[]>(
    initial.blockedKeywords.map((text, key) => ({ text, key })),
  );
  const nextKey = useRef(initial.blockedKeywords.length);
  const [pending, setPending] = useState(false),
    [mode, setMode] = useState<Mode>('normal');
  const [fresh, setFresh] = useState<Controls | null>(null),
    [notice, setNotice] = useState<string | null>(null),
    [error, setError] = useState<string | null>(null);
  const [interactive, setInteractive] = useState<string | null>(null);
  const mounted = useRef(false),
    locked = useRef(false),
    modeRef = useRef<Mode>('normal');
  const attempted = useRef<Changes>({});
  useEffect(() => {
    mounted.current = true;
    setInteractive(scope);
    return () => {
      mounted.current = false;
    };
  }, [scope]);
  const ready = interactive === scope && mounted.current;
  const draft: Controls = {
    whoCanComment: who,
    holdForReviewFrom: hold,
    blockedKeywords: normalizedKeywords(phrases.map((row) => row.text)),
  };
  const changes = changedControls(baseline, draft),
    dirty = Object.keys(changes).length > 0;
  const disabled = !ready || pending || mode !== 'normal';
  function transition(next: Mode) {
    modeRef.current = next;
    setMode(next);
  }
  function resetPhrases(words: string[]) {
    setPhrases(words.map((text) => ({ key: nextKey.current++, text })));
  }
  function reset(value: Controls) {
    setBaseline(value);
    setWho(value.whoCanComment);
    setHold(value.holdForReviewFrom);
    resetPhrases(value.blockedKeywords);
    setFresh(null);
    transition('normal');
    setError(null);
  }
  function retire() {
    transition('retired');
    setFresh(null);
    setNotice(null);
    setError(null);
  }
  function uncertain() {
    transition('uncertain');
    setError(t('settings.commentControlsPage.unconfirmed'));
  }
  function edited() {
    setNotice(null);
    setError(null);
  }
  async function save() {
    if (!ready || locked.current || modeRef.current !== 'normal' || !dirty) return;
    if (draft.blockedKeywords.length > 100) {
      setError(t('settings.commentControlsPage.keywordLimit'));
      return;
    }
    locked.current = true;
    setPending(true);
    setNotice(null);
    setError(null);
    attempted.current = changes;
    const origin = window.location.href,
      current = () => mounted.current && window.location.href === origin;
    try {
      const result = await saveCommentControls(userId, binding, baseline, draft);
      if (!current()) return;
      if (result.kind === 'retired') {
        retire();
        return;
      }
      if (result.kind === 'saved') {
        const stored = exactControls(result.value);
        if (stored && matchesChanges(stored, attempted.current)) {
          reset(stored);
          setNotice(t('common.saved'));
          return;
        }
      }
      uncertain();
    } catch {
      if (current()) uncertain();
    } finally {
      locked.current = false;
      if (current()) setPending(false);
    }
  }
  async function review() {
    if (!ready || locked.current || modeRef.current !== 'uncertain') return;
    locked.current = true;
    setPending(true);
    setError(null);
    const origin = window.location.href,
      current = () => mounted.current && window.location.href === origin;
    try {
      const result = await readCommentControls(userId, binding);
      if (!current()) return;
      if (result.kind === 'retired') {
        retire();
        return;
      }
      if (result.kind === 'ready') {
        const value = exactControls(result.value);
        if (value) {
          if (matchesChanges(value, attempted.current)) {
            reset(value);
            setNotice(t('settings.commentControlsPage.currentMatches'));
          } else {
            setFresh(value);
            transition('reviewed');
            setError(t('settings.commentControlsPage.currentDiffers'));
          }
          return;
        }
      }
      setError(t('settings.commentControlsPage.reviewUnavailable'));
    } catch {
      if (current()) setError(t('settings.commentControlsPage.reviewUnavailable'));
    } finally {
      locked.current = false;
      if (current()) setPending(false);
    }
  }
  function keepDraft() {
    if (!ready || locked.current || modeRef.current !== 'reviewed' || !fresh) return;
    setBaseline(fresh);
    setWho(attempted.current.whoCanComment ?? fresh.whoCanComment);
    setHold(attempted.current.holdForReviewFrom ?? fresh.holdForReviewFrom);
    if (attempted.current.blockedKeywords === undefined) resetPhrases(fresh.blockedKeywords);
    setFresh(null);
    transition('normal');
    setError(null);
    setNotice(null);
  }
  const whoLabel = (value: Level) => t(`settings.commentControlsPage.audience.${value}`);
  const holdLabel = (value: Level) => t(`settings.commentControlsPage.review.${value}`);
  if (mode === 'retired')
    return (
      <div role="alert" className="nx-card p-16 space-y-8">
        <p>{t('settings.commentControlsPage.ownerChanged')}</p>
        <a href={PATH} className="nx-btn-secondary">
          {t('settings.commentControlsPage.reviewCurrent')}
        </a>
      </div>
    );
  return (
    <form
      className="nx-card space-y-16 p-16"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      {notice ? (
        <p role="status" className="text-sm text-success">
          {notice}
        </p>
      ) : null}
      <div>
        <label htmlFor="comment-audience" className="nx-label">
          {t('settings.commentControlsPage.who')}
        </label>
        <select
          id="comment-audience"
          name="whoCanComment"
          className="nx-input"
          value={who}
          disabled={disabled}
          onChange={(event) => {
            if (level(event.target.value)) {
              setWho(event.target.value);
              edited();
            }
          }}
        >
          {LEVELS.map((value) => (
            <option key={value} value={value}>
              {whoLabel(value)}
            </option>
          ))}
        </select>
      </div>
      <div>
        <label htmlFor="comment-review" className="nx-label">
          {t('settings.commentControlsPage.hold')}
        </label>
        <select
          id="comment-review"
          name="holdForReviewFrom"
          className="nx-input"
          value={hold}
          disabled={disabled}
          aria-describedby="comment-review-hint"
          onChange={(event) => {
            if (level(event.target.value)) {
              setHold(event.target.value);
              edited();
            }
          }}
        >
          {reviewLevels(baseline.holdForReviewFrom, hold).map((value) => (
            <option key={value} value={value}>
              {holdLabel(value)}
            </option>
          ))}
        </select>
        <p id="comment-review-hint" className="mt-4 text-xs text-text-muted">
          {t('settings.commentControlsPage.reviewHint')}
        </p>
      </div>
      <fieldset className="space-y-8" disabled={disabled} aria-describedby="comment-keyword-hint">
        <legend className="nx-label">{t('settings.commentControlsPage.keywords')}</legend>
        <p id="comment-keyword-hint" className="text-xs text-text-muted">
          {t('settings.commentControlsPage.keywordsHint')}
        </p>
        {phrases.map((row, index) => (
          <div className="flex flex-wrap items-start gap-8" key={row.key}>
            <div className="min-w-0 flex-1">
              <label className="nx-label" htmlFor={`keyword-${row.key}`}>
                {t('settings.commentControlsPage.phrase', { count: index + 1 })}
              </label>
              <textarea
                name={`keyword-${row.key}`}
                id={`keyword-${row.key}`}
                className="nx-input resize-y"
                rows={1}
                disabled={disabled}
                value={row.text}
                onChange={(event) => {
                  const text = event.target.value;
                  setPhrases((prior) =>
                    prior.map((item) => (item.key === row.key ? { ...item, text } : item)),
                  );
                  edited();
                }}
              />
            </div>
            <button
              type="button"
              disabled={disabled}
              className="nx-btn-secondary self-end"
              aria-label={t('settings.commentControlsPage.removePhrase', { count: index + 1 })}
              onClick={() => {
                setPhrases((prior) => prior.filter((item) => item.key !== row.key));
                edited();
              }}
            >
              {t('common.remove')}
            </button>
          </div>
        ))}
        <button
          type="button"
          disabled={disabled || phrases.length >= 100}
          className="nx-btn-secondary"
          onClick={() => {
            const row = { key: nextKey.current++, text: '' };
            setPhrases((prior) => (prior.length >= 100 ? prior : [...prior, row]));
            edited();
          }}
        >
          {t('settings.commentControlsPage.addPhrase')}
        </button>
      </fieldset>
      {mode === 'reviewed' && fresh ? (
        <section className="space-y-8 rounded-md border border-border p-12">
          <h2 className="font-semibold">{t('settings.commentControlsPage.currentSettings')}</h2>
          <dl className="space-y-8 text-sm">
            <dt>{t('settings.commentControlsPage.who')}</dt>
            <dd>{whoLabel(fresh.whoCanComment)}</dd>
            <dt>{t('settings.commentControlsPage.hold')}</dt>
            <dd>{holdLabel(fresh.holdForReviewFrom)}</dd>
            <dt>{t('settings.commentControlsPage.keywords')}</dt>
            <dd>
              {fresh.blockedKeywords.length ? (
                <ul className="space-y-4">
                  {fresh.blockedKeywords.map((word) => (
                    <li key={word} className="whitespace-pre-wrap break-words">
                      {word}
                    </li>
                  ))}
                </ul>
              ) : (
                t('settings.commentControlsPage.noKeywords')
              )}
            </dd>
          </dl>
          <div className="flex flex-wrap gap-8">
            <button
              type="button"
              className="nx-btn-secondary"
              disabled={!ready || pending}
              onClick={() => {
                if (!locked.current && modeRef.current === 'reviewed') {
                  reset(fresh);
                  setNotice(null);
                }
              }}
            >
              {t('settings.commentControlsPage.useCurrent')}
            </button>
            <button
              type="button"
              className="nx-btn-secondary"
              disabled={!ready || pending}
              onClick={keepDraft}
            >
              {t('settings.commentControlsPage.keepDraft')}
            </button>
          </div>
        </section>
      ) : null}
      {mode === 'uncertain' ? (
        <button
          type="button"
          className="nx-btn-secondary"
          disabled={!ready || pending}
          onClick={() => void review()}
        >
          {t('settings.commentControlsPage.reviewCurrent')}
        </button>
      ) : mode === 'normal' ? (
        <button type="submit" className="nx-btn-primary" disabled={disabled || !dirty}>
          {t(pending ? 'settings.commentControlsPage.saving' : 'settings.commentControlsPage.save')}
        </button>
      ) : null}
    </form>
  );
}
