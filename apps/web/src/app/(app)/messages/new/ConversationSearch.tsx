'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useT } from '@/i18n/client';
import { NewConversation } from './NewConversation';
import { searchMessagePeople } from './people-search-actions';

type Outcome = Awaited<ReturnType<typeof searchMessagePeople>>;

export function ConversationSearch({
  viewerId,
  initialQuery,
  initialOutcome,
}: {
  viewerId: string;
  initialQuery: string;
  initialOutcome: Outcome;
}) {
  const t = useT();
  const [input, setInput] = useState(initialQuery);
  const [query, setQuery] = useState(initialQuery);
  const [result, setResult] = useState<Outcome>(initialOutcome);
  const [searching, setSearching] = useState(false);
  const [scopeChanged, setScopeChanged] = useState(
    !initialOutcome.ok && initialOutcome.reason === 'changed',
  );
  const generation = useRef(0);
  const invalidScope = useRef(scopeChanged);
  const reloadPath = '/messages/new';
  const clearScope = useCallback(() => {
    invalidScope.current = true;
    generation.current += 1;
    setScopeChanged(true);
    setResult({ ok: false, reason: 'changed' });
    setSearching(false);
  }, []);

  const search = useCallback(
    async (raw: string, updateHistory: boolean) => {
      if (invalidScope.current) return;
      const nextQuery = raw.trim();
      const request = ++generation.current;
      setInput(nextQuery);
      setQuery(nextQuery);
      setSearching(true);
      // Retain the selection in NewConversation, not old matches while a new read is outstanding.
      setResult({ ok: true, candidates: [], partial: false });
      try {
        const next = await searchMessagePeople(viewerId, nextQuery);
        // A detected account change invalidates the whole draft even if a later query had started.
        if (!next.ok && next.reason === 'changed') {
          clearScope();
          return;
        }
        if (request !== generation.current || invalidScope.current) return;
        setResult(next);
        if (updateHistory) {
          const href = nextQuery
            ? '/messages/new?q=' + encodeURIComponent(nextQuery)
            : '/messages/new';
          // Same-origin native history preserves the draft without depending on Flight navigation.
          if (window.location.pathname + window.location.search !== href)
            window.history.pushState(null, '', href);
        }
      } catch {
        if (request === generation.current && !invalidScope.current)
          setResult({ ok: false, reason: 'unavailable' });
      } finally {
        if (request === generation.current) setSearching(false);
      }
    },
    [viewerId, clearScope],
  );

  useEffect(() => {
    function popState() {
      if (window.location.pathname === '/messages/new') {
        const current = new URLSearchParams(window.location.search).get('q') ?? '';
        void search(current, false);
      }
    }
    window.addEventListener('popstate', popState);
    return () => {
      window.removeEventListener('popstate', popState);
      generation.current += 1;
    };
  }, [search]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void search(input, true);
  }

  if (scopeChanged)
    return (
      <div role="alert" className="nx-card space-y-12 p-24 text-center">
        <p>{t('messages.searchAccountChanged')}</p>
        <a href={reloadPath} className="nx-btn-secondary">
          {t('common.retry')}
        </a>
      </div>
    );

  return (
    <>
      {/* GET fallback still works before hydration. Once hydrated, the selection stays in memory. */}
      <form
        action="/messages/new"
        method="get"
        onSubmit={submit}
        role="search"
        className="flex gap-8"
      >
        <label htmlFor="people-query" className="sr-only">
          {t('messages.peopleSearchLabel')}
        </label>
        <input
          id="people-query"
          name="q"
          type="search"
          value={input}
          onChange={(event) => setInput(event.target.value)}
          maxLength={200}
          placeholder={t('messages.peopleSearchPlaceholder')}
          autoComplete="off"
          className="nx-input"
        />
        <button type="submit" className="nx-btn-primary shrink-0">
          {t('common.search')}
        </button>
      </form>
      {searching ? (
        <p role="status" className="text-sm text-text-muted">
          {t('routeStates.loading.search')}
        </p>
      ) : !result.ok ? (
        <div role="alert" className="nx-card p-24 text-center">
          <p className="text-sm text-text">{t('messages.peopleSearchFailed')}</p>
        </div>
      ) : query === '' ? (
        <div className="nx-card p-24 text-center">
          <p className="text-sm font-medium text-text">{t('messages.newPrompt')}</p>
          <p className="mt-4 text-xs text-text-muted">{t('messages.newPromptHint')}</p>
        </div>
      ) : result.candidates.length === 0 && !result.partial ? (
        <div className="nx-card p-24 text-center">
          <p className="text-sm font-medium text-text">{t('messages.peopleNone', { query })}</p>
          <p className="mt-4 text-xs text-text-muted">{t('messages.peopleNoneHint')}</p>
        </div>
      ) : null}
      {!searching && result.ok && result.partial ? (
        <p role="status" className="text-sm text-text-muted">
          {t('search.partial')}
        </p>
      ) : null}
      <NewConversation
        viewerId={viewerId}
        onScopeChanged={clearScope}
        candidates={result.ok ? result.candidates : []}
      />
    </>
  );
}
