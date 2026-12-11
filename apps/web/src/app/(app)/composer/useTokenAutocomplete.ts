'use client';

import { useCallback, useEffect, useState } from 'react';
import { suggestTags, suggestUsers, type Suggestion } from '../../_ui/suggest-actions';

/**
 * @mention and #hashtag suggestions for a textarea.
 *
 * <h2>What counts as the token</h2>
 * The run of letters, digits, `_` and `.` immediately before the caret, when it starts with `@` or `#` and the
 * sigil is at the start of the text or after whitespace — so an email address (`a@b.com`) or a URL fragment
 * does not trigger people search. Unicode-aware, because a Hindi hashtag is as much a hashtag as an English
 * one. Two characters minimum, which is also the server's minimum.
 *
 * <h2>Budget</h2>
 * Debounced, so fast typing costs one request per pause. Each result belongs to a specific token
 * and caret position. Every request draws on the same search rate limit as a real query.
 *
 * <h2>Keys</h2>
 * Down/Up move (wrapping), Enter or Tab accept, Escape dismisses until the token changes. With the list
 * closed, every key does what it normally does — Enter still makes a new line.
 */
const TOKEN = /(^|\s)([@#])([\p{L}\p{M}\p{N}_.]{2,50})$/u;
const DEBOUNCE_MS = 200;
const NO_SUGGESTIONS: Suggestion[] = [];

interface Token {
  sigil: '@' | '#';
  query: string;
  /** Index of the sigil in the text. */
  start: number;
  /** Index of the caret (the token's end). */
  end: number;
}

function tokenAt(text: string, caret: number): Token | null {
  const before = text.slice(0, caret);
  const match = TOKEN.exec(before);
  if (match?.index === undefined) {
    return null;
  }
  const sigil = match[2] as '@' | '#';
  const query = match[3] ?? '';
  return { sigil, query, start: caret - query.length - 1, end: caret };
}

function readToken(element: HTMLTextAreaElement): Token | null {
  const caret = element.selectionStart;
  return caret === element.selectionEnd ? tokenAt(element.value, caret) : null;
}

function tokenKey(token: Token | null): string | null {
  return token ? `${token.sigil}${token.query}@${token.start}` : null;
}

export function useTokenAutocomplete(
  ref: React.RefObject<HTMLTextAreaElement | null>,
  text: string,
  setText: (value: string) => void,
) {
  const [token, setToken] = useState<Token | null>(null);
  const [result, setResult] = useState<{ key: string; items: Suggestion[] } | null>(null);
  const [active, setActive] = useState(0);
  const [dismissed, setDismissed] = useState<string | null>(null);

  const onInput = useCallback((element: HTMLTextAreaElement) => {
    setToken(readToken(element));
  }, []);

  const key = tokenKey(token);

  useEffect(() => {
    if (!token || key === null || key === dismissed) {
      setResult(null);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      const request = token.sigil === '@' ? suggestUsers(token.query) : suggestTags(token.query);
      void request.then((items) => {
        if (!cancelled) {
          setResult({ key, items });
          setActive(0);
        }
      });
    }, DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // The key encodes the token's start, sigil and full query.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, dismissed]);

  const suggestions = key !== null && result?.key === key ? result.items : NO_SUGGESTIONS;
  const open = suggestions.length > 0 && key !== dismissed;

  const choose = useCallback(
    (suggestion: Suggestion) => {
      const element = ref.current;
      if (!token || element?.value !== text || tokenKey(readToken(element)) !== key) {
        return;
      }
      const insert = suggestion.kind === 'user' ? `@${suggestion.handle} ` : `#${suggestion.tag} `;
      const next = text.slice(0, token.start) + insert + text.slice(token.end);
      setText(next);
      setToken(null);
      setResult(null);
      const caret = token.start + insert.length;
      requestAnimationFrame(() => {
        const element = ref.current;
        if (element) {
          element.focus();
          element.setSelectionRange(caret, caret);
        }
      });
    },
    [token, text, setText, ref, key],
  );

  const onKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (!open || event.nativeEvent.isComposing) return;
      const current = readToken(event.currentTarget);
      if (event.currentTarget.value !== text || tokenKey(current) !== key) {
        setToken(current);
        return;
      }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const step = event.key === 'ArrowDown' ? 1 : -1;
        setActive((index) => (index + step + suggestions.length) % suggestions.length);
      } else if (event.key === 'Enter' || event.key === 'Tab') {
        const chosen = suggestions[active];
        if (chosen) {
          event.preventDefault();
          choose(chosen);
        }
      } else if (event.key === 'Escape') {
        event.preventDefault();
        setDismissed(key);
      }
    },
    [open, suggestions, active, choose, key, text],
  );

  const close = useCallback(() => {
    // Deferred so a mouse choice (which prevents blur anyway) and a focus return can settle first.
    setTimeout(() => setToken(null), 100);
  }, []);

  return { open, suggestions, active, setActive, choose, onKeyDown, onInput, close };
}
