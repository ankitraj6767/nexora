'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { brand } from '@nexora/design-tokens';

/**
 * The search input.
 *
 * <h2>Submit-driven, not keystroke-driven</h2>
 * There is no debounced type-ahead here, and that is a decision rather than a shortcut. Every keystroke
 * would be a server round trip that draws down the same search rate-limit budget as a real query, and
 * the results are server-rendered — so a per-keystroke search means a full route re-render per character.
 *
 * `GET /search/users/suggest` exists for exactly this and is the right way to add autocomplete later: it
 * is prefix-only, capped at ten, and deliberately not written to the caller's search history so a
 * type-ahead does not fill somebody's history with every prefix of every word they typed. Wiring it needs
 * a popover and a debounce, and is tracked in TODO.md rather than half-built here.
 *
 * <h2>A real form</h2>
 * `<form>` with a submit rather than an onClick, so Enter works, the on-screen keyboard shows a Search
 * key on mobile, and `type="search"` gets the platform's clear button for free.
 */
export function SearchBox({ initialQuery, tab }: { initialQuery: string; tab: string }) {
  const router = useRouter();
  const [value, setValue] = useState(initialQuery);

  return (
    <form
      role="search"
      onSubmit={(event) => {
        event.preventDefault();
        const query = value.trim();
        if (query === '') {
          // Empty submit goes to the discovery surface rather than searching for nothing.
          router.push('/search');
          return;
        }
        // The tab is preserved across a new query: somebody filtered to People and then refined their
        // words almost never wanted to be dropped back to Top.
        router.push(`/search?q=${encodeURIComponent(query)}&tab=${tab}`);
      }}
      className="flex gap-8"
    >
      <label htmlFor="search-input" className="sr-only">
        Search {brand.name}
      </label>
      <input
        id="search-input"
        type="search"
        value={value}
        onChange={(event) => setValue(event.target.value)}
        placeholder="Search people, posts and tags"
        // enterKeyHint makes the mobile keyboard's action key say "Search" rather than "Go".
        enterKeyHint="search"
        autoComplete="off"
        className="nx-input"
      />
      <button type="submit" className="nx-btn-primary px-20">
        Search
      </button>
    </form>
  );
}
