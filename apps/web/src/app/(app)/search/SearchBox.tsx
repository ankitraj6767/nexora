'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useId, useRef, useState } from 'react';
import { brand } from '@nexora/design-tokens';
import { useT } from '@/i18n/client';
import { tagPath } from '@/lib/hashtags';
import { searchPath, type SearchOrigin } from '@/lib/search-origin';
import { suggestTags, suggestUsers, type Suggestion } from '../../_ui/suggest-actions';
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
  const [value, setValue] = useState(initialQuery);
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const listId = useId();
  const sequence = useRef(0);

  useEffect(() => {
    const current = ++sequence.current;
    const query = value.trim();
    if (Array.from(query.replace(/^[@#]/, '')).length < 2 || query === initialQuery.trim()) {
      setSuggestions([]);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      // A leading # asks for tags only and @ for people only; otherwise both, people first.
      const wantsTags = !query.startsWith('@');
      const wantsPeople = !query.startsWith('#');
      void Promise.all([
        wantsPeople ? suggestUsers(query, 5) : Promise.resolve([]),
        wantsTags ? suggestTags(query, 4) : Promise.resolve([]),
      ]).then(([people, tags]) => {
        if (!cancelled && current === sequence.current) {
          setSuggestions([...people, ...tags]);
          setActive(-1);
          setOpen(true);
        }
      });
    }, DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [value, initialQuery]);

  const expanded = open && suggestions.length > 0;

  const go = (suggestion: Suggestion) => {
    setOpen(false);
    router.push(suggestion.kind === 'user' ? `/u/${suggestion.handle}` : tagPath(suggestion.tag));
  };

  return (
    <form
      role="search"
      onSubmit={(event) => {
        event.preventDefault();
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
          value={value}
          onChange={(event) => {
            // A late response or highlighted option from the old value must not steer this input.
            sequence.current++;
            setSuggestions([]);
            setActive(-1);
            setOpen(false);
            setValue(event.target.value);
          }}
          onKeyDown={(event) => {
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
          onBlur={() => setTimeout(() => setOpen(false), 100)}
          onFocus={() => suggestions.length > 0 && setOpen(true)}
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
        <p className="sr-only" aria-live="polite">
          {expanded ? t('composer.suggestionsAvailable', { count: suggestions.length }) : ''}
        </p>
      </div>
      <button type="submit" className="nx-btn-primary px-20">
        {t('common.search')}
      </button>
    </form>
  );
}
