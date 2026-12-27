'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useId, useRef, useState } from 'react';
import { brand } from '@nexora/design-tokens';
import { useT } from '@/i18n/client';
import { tagPath } from '@/lib/hashtags';
import { searchPath, type SearchOrigin } from '@/lib/search-origin';
import type { Suggestion } from '../../_ui/suggest-actions';
import { suggestSearchBox } from './search-suggest-actions';
import { useReactionViewer } from '@/app/_post/reactions';
import { SuggestionList, optionId } from '../../_ui/SuggestionList';

/**
 * The search input, with type-ahead.
 *
 * <h2>Results are still submit-driven</h2>
 * The results page is server-rendered and each query draws down the search rate limit, so typing never runs
 * a search. What typing does is *suggest*: people from `GET /search/users/suggest` (prefix-only, capped, and
 * never written to the search history — so a type-ahead does not fill somebody's history with every prefix
 * they typed) and hashtags from `GET /search/hashtags`. Choosing a suggestion goes straight to that profile or
 * tag page; pressing Enter with nothing highlighted searches for the text, as before.
 *
 * <h2>The ARIA combobox pattern</h2>
 * `role="combobox"` on the input with `aria-expanded`, `aria-controls` and `aria-autocomplete="list"`; the
 * suggestions are a `listbox`, and the input keeps focus while `aria-activedescendant` names the highlighted
 * option. Down/Up move (wrapping), Enter chooses the highlighted option, Escape closes the list (and a second
 * Escape clears the field, the platform's own behaviour for `type="search"`).
 *
 * <h2>A real form</h2>
 * `<form>` with a submit, so Enter works, the on-screen keyboard shows a Search key on mobile, and
 * `type="search"` gets the platform's clear button for free.
 */
const DEBOUNCE_MS = 200;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function SearchBox({
  initialQuery,
  tab,
  origin,
}: {
  initialQuery: string;
  tab: string;
  origin?: SearchOrigin;
}) {
  const t = useT();
  const router = useRouter();
  const activeOwner = useReactionViewer();
  const initialOwner = useRef(activeOwner);
  const retired = useRef(false);
  const owner = initialOwner.current;
  if (activeOwner !== owner) retired.current = true;
  const ownerMatches =
    typeof owner === 'string' && UUID.test(owner) && activeOwner === owner && !retired.current;
  const alive = useRef(false);
  const [mounted, setMounted] = useState(false);
  const [scopeChanged, setScopeChanged] = useState(false);
  const [suggestionUnavailable, setSuggestionUnavailable] = useState(false);
  const focused = useRef(false);
  const allowedSelection = useRef<Suggestion[]>([]);
  if (!ownerMatches || scopeChanged) allowedSelection.current = [];
  useEffect(() => {
    alive.current = true;
    setMounted(true);
    return () => {
      alive.current = false;
      allowedSelection.current = [];
    };
  }, []);
  const [value, setValue] = useState(initialQuery);
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const listId = useId();
  const sequence = useRef(0);

  useEffect(() => {
    const current = ++sequence.current;
    const query = value.trim();
    if (
      !mounted ||
      !ownerMatches ||
      !owner ||
      scopeChanged ||
      Array.from(query.replace(/^[@#]/, '')).length < 2 ||
      query === initialQuery.trim()
    ) {
      allowedSelection.current = [];
      setSuggestions([]);
      setSuggestionUnavailable(false);
      return;
    }
    let cancelled = false;
    const valid = () =>
      !cancelled && alive.current && !retired.current && current === sequence.current;
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const reply = await suggestSearchBox(query, owner);
          if (!valid()) return;
          if (reply.kind === 'scope-changed') {
            retired.current = true;
            allowedSelection.current = [];
            setSuggestions([]);
            setScopeChanged(true);
            setOpen(false);
            return;
          }
          if (reply.kind !== 'ready' || reply.owner !== owner || reply.query !== query) {
            allowedSelection.current = [];
            setSuggestions([]);
            setSuggestionUnavailable(true);
            setOpen(false);
            return;
          }
          allowedSelection.current = reply.suggestions;
          setSuggestions(reply.suggestions);
          setSuggestionUnavailable(reply.partial);
          setActive(-1);
          setOpen(focused.current && reply.suggestions.length > 0);
        } catch {
          if (valid()) {
            allowedSelection.current = [];
            setSuggestions([]);
            setSuggestionUnavailable(true);
            setOpen(false);
          }
        }
      })();
    }, DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [value, initialQuery, mounted, ownerMatches, owner, scopeChanged]);

  const available = mounted && ownerMatches && !scopeChanged;
  const expanded = available && open && suggestions.length > 0;

  const go = (suggestion: Suggestion) => {
    if (!available || retired.current || !allowedSelection.current.includes(suggestion)) return;
    setOpen(false);
    router.push(suggestion.kind === 'user' ? `/u/${suggestion.handle}` : tagPath(suggestion.tag));
  };

  return (
    <form
      role="search"
      onSubmit={(event) => {
        event.preventDefault();
        if (!available || retired.current) return;
        const chosen = expanded && active >= 0 ? suggestions[active] : undefined;
        if (chosen) {
          go(chosen);
          return;
        }
        setOpen(false);
        const query = value.trim();
        if (query === '') {
          // Empty submit goes to the discovery surface rather than searching for nothing.
          router.push(searchPath(new URLSearchParams(origin ? { tab } : {}), origin));
          return;
        }
        // The tab is preserved across a new query: somebody filtered to People and then refined their
        // words almost never wanted to be dropped back to Top.
        router.push(searchPath(new URLSearchParams({ q: query, tab }), origin));
      }}
      className="flex gap-8"
    >
      <div className="relative min-w-0 flex-1">
        <label htmlFor="search-input" className="sr-only">
          {t('search.label', { brand: brand.name })}
        </label>
        <input
          id="search-input"
          type="search"
          role="combobox"
          aria-expanded={expanded}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={expanded && active >= 0 ? optionId(listId, active) : undefined}
          value={ownerMatches && !scopeChanged ? value : ''}
          disabled={!available}
          onChange={(event) => {
            // A late response or highlighted option from the old value must not steer this input.
            if (!available || retired.current) return;
            sequence.current++;
            allowedSelection.current = [];
            setSuggestions([]);
            setSuggestionUnavailable(false);
            setActive(-1);
            setOpen(false);
            setValue(event.target.value);
          }}
          onKeyDown={(event) => {
            if (!available || retired.current) return;
            if (!expanded) {
              if (event.key === 'ArrowDown' && suggestions.length > 0) {
                event.preventDefault();
                setOpen(true);
                setActive(0);
              }
              return;
            }
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault();
              const step = event.key === 'ArrowDown' ? 1 : -1;
              setActive((index) => (index + step + suggestions.length) % suggestions.length);
            } else if (event.key === 'Escape') {
              event.preventDefault();
              setOpen(false);
              setActive(-1);
            }
          }}
          onBlur={() => {
            focused.current = false;
            setTimeout(() => {
              if (alive.current && !focused.current) setOpen(false);
            }, 100);
          }}
          onFocus={() => {
            focused.current = true;
            if (available && suggestions.length > 0) setOpen(true);
          }}
          placeholder={t('search.placeholder')}
          // enterKeyHint makes the mobile keyboard's action key say "Search" rather than "Go".
          enterKeyHint="search"
          autoComplete="off"
          className="nx-input"
        />
        {/* Always in the DOM so `aria-controls` points at something; empty and hidden when closed. */}
        {expanded ? (
          <SuggestionList
            id={listId}
            label={t('search.suggestions')}
            suggestions={suggestions}
            active={active}
            onChoose={go}
            onHover={setActive}
            className="absolute inset-x-0 top-full mt-4"
          />
        ) : (
          <ul id={listId} role="listbox" aria-label={t('search.suggestions')} hidden />
        )}
        {!ownerMatches || scopeChanged ? (
          <div role="alert" className="mt-4 space-y-4 text-xs text-text-muted">
            <p>{t('search.suggestionScopeChanged')}</p>
            <a href={searchPath(new URLSearchParams(), origin)} className="nx-focusable underline">
              {t('search.startOver')}
            </a>
          </div>
        ) : (
          <p className="sr-only" aria-live="polite">
            {expanded ? t('composer.suggestionsAvailable', { count: suggestions.length }) : ''}
            {suggestionUnavailable ? ' ' + t('search.suggestionsUnavailable') : ''}
          </p>
        )}
      </div>
      <button type="submit" disabled={!available} className="nx-btn-primary px-20">
        {t('common.search')}
      </button>
    </form>
  );
}
