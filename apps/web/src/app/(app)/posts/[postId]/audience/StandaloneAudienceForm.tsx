'use client';
import { useEffect, useRef, useState } from 'react';
import { useT } from '@/i18n/client';
import { audienceText } from '@/lib/format';
import {
  allowedEffectiveAudience,
  STANDALONE_AUDIENCES,
  standaloneAudience,
  standaloneRevision,
} from '@/lib/standalone-audience';
import type { StandaloneAudience } from '@/lib/standalone-audience';
import { readStandaloneAudience, saveStandaloneAudience } from './actions';
type Mode =
  | 'edit'
  | 'confirm'
  | 'uncertain'
  | 'reviewed'
  | 'saved'
  | 'retired'
  | 'contentChanged'
  | 'reviewedContentChanged';
export function StandaloneAudienceForm({
  postId,
  ownerId,
  binding,
  initial,
  initialRevision,
}: {
  postId: string;
  ownerId: string;
  binding: string;
  initial: StandaloneAudience;
  initialRevision: string;
}) {
  const t = useT(),
    scope = `${ownerId}:${binding}:${postId}`;
  const [current, setCurrent] = useState(initial),
    [selected, setSelected] = useState(initial);
  const [reviewedRevision, setReviewedRevision] = useState(initialRevision);
  const [mode, setMode] = useState<Mode>('edit'),
    modeRef = useRef<Mode>('edit');
  const [pending, setPending] = useState(false),
    [interactive, setInteractive] = useState<string | null>(null),
    [error, setError] = useState<string | null>(null),
    [notice, setNotice] = useState<string | null>(null);
  const mounted = useRef(false),
    lock = useRef(false);
  useEffect(() => {
    mounted.current = true;
    setInteractive(scope);
    return () => {
      mounted.current = false;
    };
  }, [scope]);
  const ready = interactive === scope && mounted.current;
  function changeMode(next: Mode) {
    modeRef.current = next;
    setMode(next);
  }
  function retire() {
    changeMode('retired');
    setError(null);
    setNotice(null);
  }
  function unknown() {
    changeMode('uncertain');
    setError(t('post.standaloneAudience.unconfirmed'));
  }
  async function save() {
    if (!ready || lock.current || modeRef.current !== 'confirm' || selected === current) return;
    lock.current = true;
    setPending(true);
    setError(null);
    setNotice(null);
    const expected = current,
      requested = selected,
      origin = window.location.href,
      active = () => mounted.current && window.location.href === origin;
    try {
      const result = await saveStandaloneAudience(
        postId,
        ownerId,
        binding,
        expected,
        requested,
        reviewedRevision,
      );
      if (!active()) return;
      if (result.kind === 'retired') {
        retire();
        return;
      }
      if (result.kind === 'contentChanged') {
        changeMode('contentChanged');
        setError(t('post.standaloneAudience.contentChanged'));
        return;
      }
      if (
        result.kind === 'saved' &&
        standaloneAudience(result.audience) &&
        allowedEffectiveAudience(result.audience, requested)
      ) {
        setCurrent(result.audience);
        changeMode('saved');
        setNotice(
          t(
            result.audience === expected
              ? 'post.standaloneAudience.unchanged'
              : result.audience !== requested
                ? 'post.standaloneAudience.narrower'
                : 'post.standaloneAudience.saved',
            { audience: audienceText(t, result.audience) },
          ),
        );
        return;
      }
      unknown();
    } catch {
      if (active()) unknown();
    } finally {
      lock.current = false;
      if (active()) setPending(false);
    }
  }
  async function review() {
    if (!ready || lock.current || modeRef.current !== 'uncertain') return;
    lock.current = true;
    setPending(true);
    setError(null);
    const origin = window.location.href,
      active = () => mounted.current && window.location.href === origin;
    try {
      const result = await readStandaloneAudience(postId, ownerId, binding);
      if (!active()) return;
      if (result.kind === 'retired') {
        retire();
        return;
      }
      if (
        result.kind === 'ready' &&
        standaloneAudience(result.audience) &&
        standaloneRevision(result.revision)
      ) {
        setCurrent(result.audience);
        if (result.revision !== reviewedRevision) {
          changeMode('reviewedContentChanged');
          setError(t('post.standaloneAudience.reviewedContentChanged'));
        } else changeMode('reviewed');
        setReviewedRevision(result.revision);
        setNotice(
          t('post.standaloneAudience.reviewed', { audience: audienceText(t, result.audience) }),
        );
        return;
      }
      setError(t('post.standaloneAudience.reviewUnavailable'));
    } catch {
      if (active()) setError(t('post.standaloneAudience.reviewUnavailable'));
    } finally {
      lock.current = false;
      if (active()) setPending(false);
    }
  }
  if (mode === 'retired')
    return (
      <div role="alert" className="nx-card p-16 space-y-8">
        <p>{t('post.standaloneAudience.ownerChanged')}</p>
        <a href={`/posts/${postId}/audience`} className="nx-btn-secondary">
          {t('post.standaloneAudience.review')}
        </a>
      </div>
    );
  return (
    <div className="nx-card space-y-16 p-16">
      <p>
        {t(
          mode === 'uncertain' || mode === 'contentChanged' || pending
            ? 'post.standaloneAudience.lastKnown'
            : 'post.standaloneAudience.current',
          { audience: audienceText(t, current) },
        )}
      </p>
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
      {mode === 'edit' ? (
        <div className="space-y-8">
          <label htmlFor="standalone-audience" className="nx-label">
            {t('post.standaloneAudience.choose')}
          </label>
          <select
            id="standalone-audience"
            name="audience"
            className="nx-input"
            value={selected}
            disabled={!ready || pending}
            onChange={(event) => {
              if (standaloneAudience(event.target.value)) setSelected(event.target.value);
              setNotice(null);
            }}
          >
            {STANDALONE_AUDIENCES.map((value) => (
              <option key={value} value={value}>
                {audienceText(t, value)}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="nx-btn-primary"
            disabled={!ready || pending || selected === current}
            onClick={() => {
              if (ready && !lock.current && modeRef.current === 'edit' && selected !== current)
                changeMode('confirm');
            }}
          >
            {t('post.standaloneAudience.continue')}
          </button>
        </div>
      ) : null}
      {mode === 'confirm' ? (
        <div className="space-y-8">
          <p>{t('post.standaloneAudience.confirm', { audience: audienceText(t, selected) })}</p>
          <p className="text-xs text-text-muted">{t('post.standaloneAudience.ceiling')}</p>
          <div className="flex flex-wrap gap-8">
            <button
              type="button"
              className="nx-btn-secondary"
              disabled={pending}
              onClick={() => {
                if (!lock.current && modeRef.current === 'confirm') changeMode('edit');
              }}
            >
              {t('common.cancel')}
            </button>
            <button
              type="button"
              className="nx-btn-primary"
              disabled={!ready || pending}
              onClick={() => void save()}
            >
              {t(pending ? 'post.standaloneAudience.saving' : 'post.standaloneAudience.save')}
            </button>
          </div>
        </div>
      ) : null}
      {mode === 'contentChanged' || mode === 'reviewedContentChanged' ? (
        <a href={`/posts/${postId}/audience`} className="nx-btn-secondary">
          {t('post.standaloneAudience.editAgain')}
        </a>
      ) : null}
      {mode === 'uncertain' ? (
        <div className="space-y-8">
          <p>{t('post.standaloneAudience.requested', { audience: audienceText(t, selected) })}</p>
          <button
            type="button"
            className="nx-btn-secondary"
            disabled={!ready || pending}
            onClick={() => void review()}
          >
            {t('post.standaloneAudience.review')}
          </button>
        </div>
      ) : null}
      {mode === 'reviewed' ? (
        <div className="space-y-8">
          <p>{t('post.standaloneAudience.requested', { audience: audienceText(t, selected) })}</p>
          <button
            type="button"
            className="nx-btn-secondary"
            disabled={!ready || pending}
            onClick={() => {
              if (!lock.current && modeRef.current === 'reviewed') {
                setNotice(null);
                changeMode('edit');
              }
            }}
          >
            {t('post.standaloneAudience.editAgain')}
          </button>
        </div>
      ) : null}
      {mode === 'saved' ? (
        <a href={`/posts/${postId}/audience`} className="nx-btn-secondary">
          {t('post.standaloneAudience.editAgain')}
        </a>
      ) : null}
    </div>
  );
}
