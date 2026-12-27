'use client';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useReactionViewer } from '@/app/_post/reactions';
import { useT } from '@/i18n/client';
import { deletePage, setPagePublication } from './page-publication-actions';
import {
  validPageDeletion,
  type PublicationScope,
  type PublicationTarget,
} from '@/lib/page-publication-receipt';
export function PublicationPanel({
  scope,
  header,
}: {
  scope: PublicationScope;
  header: ReactNode;
}) {
  const t = useT(),
    actor = useReactionViewer(),
    initial = useRef(JSON.stringify(scope)),
    retired = useRef(false),
    mounted = useRef(false),
    lock = useRef(false);
  const [ready, setReady] = useState(false),
    [confirming, setConfirming] = useState(false),
    [pending, setPending] = useState(false),
    [error, setError] = useState<string | null>(null),
    [result, setResult] = useState<
      PublicationTarget | 'unknown' | 'deleted' | 'deleteUnknown' | null
    >(null),
    [deleteConfirming, setDeleteConfirming] = useState(false),
    [typedSlug, setTypedSlug] = useState('');
  if (actor !== scope.viewerId || initial.current !== JSON.stringify(scope)) retired.current = true;
  useEffect(() => {
    mounted.current = true;
    setReady(true);
    return () => {
      mounted.current = false;
    };
  }, []);
  const desired: PublicationTarget = scope.state === 'PUBLISHED' ? 'UNPUBLISHED' : 'PUBLISHED';
  const publish = desired === 'PUBLISHED';
  const run = async () => {
    if (!mounted.current || retired.current || lock.current || !confirming) return;
    lock.current = true;
    setPending(true);
    setError(null);
    try {
      const reply = await setPagePublication(scope, desired);
      if (!mounted.current || retired.current) return;
      if (reply.ok || reply.unconfirmed) {
        retired.current = true;
        setResult(reply.ok && reply.state === desired ? reply.state : 'unknown');
        return;
      }
      setError(reply.error ?? t('pages.publication.error'));
      lock.current = false;
    } catch {
      if (mounted.current && !retired.current) {
        retired.current = true;
        setResult('unknown');
      }
    } finally {
      if (mounted.current) setPending(false);
    }
  };
  const runDelete = async () => {
    if (
      !mounted.current ||
      retired.current ||
      lock.current ||
      !deleteConfirming ||
      !validPageDeletion(scope, typedSlug)
    )
      return;
    lock.current = true;
    setPending(true);
    setError(null);
    try {
      const reply = await deletePage(scope, typedSlug);
      if (!mounted.current || retired.current) return;
      if (reply.ok || reply.unconfirmed) {
        retired.current = true;
        setResult(reply.ok ? 'deleted' : 'deleteUnknown');
        return;
      }
      setError(reply.error ?? t('pages.publication.error'));
      lock.current = false;
    } catch {
      if (mounted.current && !retired.current) {
        retired.current = true;
        setResult('deleteUnknown');
      }
    } finally {
      if (mounted.current) setPending(false);
    }
  };
  if (retired.current) {
    if (actor !== scope.viewerId || initial.current !== JSON.stringify(scope)) return null;
    return (
      <section
        role={result && result !== 'unknown' && result !== 'deleteUnknown' ? 'status' : 'alert'}
        className="nx-card p-16 space-y-8"
      >
        <p>
          {t(
            result === 'PUBLISHED'
              ? 'pages.publication.published'
              : result === 'UNPUBLISHED'
                ? 'pages.publication.unpublished'
                : result === 'deleted'
                  ? 'pages.publication.deleted'
                  : result === 'deleteUnknown'
                    ? 'pages.publication.deleteUnconfirmed'
                    : 'pages.publication.unconfirmed',
          )}
        </p>
        {result === 'deleted' || result === 'deleteUnknown' ? (
          // Deliberate fresh own managed pages read, not a stale Flight or proof by list absence.
          // eslint-disable-next-line @next/next/no-html-link-for-pages
          <a href="/pages/managed" className="nx-btn-secondary">
            {t('pages.publication.reviewManaged')}
          </a>
        ) : (
          <a href={`/pages/${scope.pageId}/publication`} className="nx-btn-secondary">
            {t('pages.publication.review')}
          </a>
        )}
      </section>
    );
  }
  return (
    <div className="space-y-16">
      {header}
      <section className="nx-card p-16 space-y-12" aria-labelledby="publication-state-heading">
        <h2 id="publication-state-heading" className="text-base font-semibold text-text">
          {t('pages.publication.current')}
        </h2>
        <p className="text-sm text-text-muted">
          {t(
            scope.state === 'PUBLISHED'
              ? 'pages.publication.statePublished'
              : scope.state === 'UNPUBLISHED'
                ? 'pages.publication.stateUnpublished'
                : 'pages.publication.stateDraft',
          )}
        </p>
        {confirming ? (
          <div className="rounded-lg border border-border p-12 space-y-8">
            <p className="text-sm text-text">
              {t(
                publish ? 'pages.publication.publishConfirm' : 'pages.publication.unpublishConfirm',
              )}
            </p>
            <div className="flex flex-wrap gap-8">
              <button
                type="button"
                disabled={!ready || pending}
                onClick={() => {
                  void run();
                }}
                className={publish ? 'nx-btn-primary' : 'nx-btn-danger'}
              >
                {pending
                  ? t('common.saving')
                  : t(
                      publish
                        ? 'pages.publication.confirmPublish'
                        : 'pages.publication.confirmUnpublish',
                    )}
              </button>
              <button
                type="button"
                disabled={!ready || pending}
                onClick={() => setConfirming(false)}
                className="nx-btn-ghost"
              >
                {t('common.cancel')}
              </button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            disabled={!ready || pending}
            className="nx-btn-secondary"
            onClick={() => {
              setConfirming(true);
              setDeleteConfirming(false);
              setTypedSlug('');
              setError(null);
            }}
          >
            {t(publish ? 'pages.publication.publish' : 'pages.publication.unpublish')}
          </button>
        )}
      </section>
      <section aria-labelledby="delete-page-heading" className="nx-card p-16 space-y-12">
        <h2 id="delete-page-heading" className="text-base font-semibold text-danger">
          {t('pages.publication.deleteTitle')}
        </h2>
        <p className="text-sm text-text-muted">{t('pages.publication.deleteHint')}</p>
        {deleteConfirming ? (
          <div className="rounded-lg border border-danger p-12 space-y-8">
            <p className="text-sm text-text">
              {t('pages.publication.deleteConfirm', { slug: scope.slug })}
            </p>
            <label htmlFor="delete-page-slug" className="block text-xs text-text-muted">
              {t('pages.publication.deleteLabel')}
            </label>
            <input
              id="delete-page-slug"
              className="nx-input"
              value={typedSlug}
              autoComplete="off"
              disabled={!ready || pending}
              onChange={(event) => setTypedSlug(event.target.value)}
            />
            <div className="flex flex-wrap gap-8">
              <button
                type="button"
                className="nx-btn-danger"
                disabled={!ready || pending || !validPageDeletion(scope, typedSlug)}
                onClick={() => {
                  void runDelete();
                }}
              >
                {pending ? t('common.saving') : t('pages.publication.confirmDelete')}
              </button>
              <button
                type="button"
                disabled={!ready || pending}
                className="nx-btn-ghost"
                onClick={() => {
                  setDeleteConfirming(false);
                  setTypedSlug('');
                  setError(null);
                }}
              >
                {t('common.cancel')}
              </button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            className="nx-btn-danger"
            disabled={!ready || pending}
            onClick={() => {
              setDeleteConfirming(true);
              setConfirming(false);
              setTypedSlug('');
              setError(null);
            }}
          >
            {t('pages.publication.delete')}
          </button>
        )}
      </section>
      {error ? (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
