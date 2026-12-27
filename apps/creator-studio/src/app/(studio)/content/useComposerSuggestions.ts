'use client';
import { useEffect, useRef, useState } from 'react';
import { suggestComposer } from './composer-suggestion-actions';
import {
  insertSuggestion,
  tokenAt,
  tokenKey,
  type ComposerSuggestion,
  type ComposerToken,
  type SuggestionResult,
} from './composer-suggestion-receipt';
const NONE: ComposerSuggestion[] = [];
export function useComposerSuggestions(
  ref: React.RefObject<HTMLTextAreaElement | null>,
  body: string,
  setBody: (value: string) => void,
  owner: string | undefined,
  enabled: boolean,
  maxChars: number,
) {
  const [token, setToken] = useState<{ owner: string; token: ComposerToken } | null>(null),
    [result, setResult] = useState<{ key: string; value: SuggestionResult } | null>(null),
    [active, setActive] = useState(0),
    [dismissed, setDismissed] = useState<string | null>(null);
  const composing = useRef(false),
    mounted = useRef(true),
    current = useRef<{ owner: string | undefined; key: string | null; enabled: boolean }>({
      owner,
      key: null,
      enabled,
    });
  const selected =
    enabled && token?.owner === owner && token?.token.text === body ? token.token : null;
  const key = tokenKey(selected, owner);
  current.current = { owner, key: key === dismissed ? null : key, enabled };
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    setToken(null);
    setResult(null);
    setDismissed(null);
  }, [owner, enabled]);
  useEffect(() => {
    if (!key || !selected || !owner || key === dismissed) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void suggestComposer(owner, selected.sigil, selected.query)
        .then((value) => {
          if (
            !cancelled &&
            mounted.current &&
            current.current.key === key &&
            current.current.owner === owner &&
            current.current.enabled
          ) {
            setResult({ key, value });
            setActive(0);
          }
        })
        .catch(() => undefined);
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // key includes the exact current local text, caret, query and owner; no extra draft content goes to the service.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, dismissed]);
  const items =
    key !== null && result?.key === key && key !== dismissed ? result.value.items : NONE;
  const open = items.length > 0;
  const highlighted = open ? Math.min(Math.max(active, 0), items.length - 1) : 0;
  function input(element: HTMLTextAreaElement) {
    if (!enabled || composing.current || !owner) {
      close();
      return;
    }
    const next = tokenAt(element.value, element.selectionStart, element.selectionEnd);
    const nextKey = tokenKey(next, owner);
    current.current.key = nextKey === dismissed ? null : nextKey;
    setToken(next ? { owner, token: next } : null);
  }
  function close() {
    current.current.key = null;
    setToken(null);
    setResult(null);
  }
  function choose(item: ComposerSuggestion) {
    const el = ref.current;
    if (
      !mounted.current ||
      !current.current.enabled ||
      current.current.owner !== owner ||
      current.current.key !== key ||
      !open ||
      !selected ||
      el?.value !== body ||
      tokenKey(tokenAt(el.value, el.selectionStart, el.selectionEnd), owner) !== key ||
      !items.some((candidate) => candidate.value === item.value)
    )
      return;
    const next = insertSuggestion(selected, item, maxChars);
    if (!next) return;
    setBody(next.body);
    close();
    requestAnimationFrame(() => {
      if (mounted.current && current.current.owner === owner && ref.current === el) {
        el.focus();
        el.setSelectionRange(next.caret, next.caret);
      }
    });
  }
  function onKeyDown(event: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (!open || composing.current || event.nativeEvent.isComposing) return;
    const actual = tokenAt(
      event.currentTarget.value,
      event.currentTarget.selectionStart,
      event.currentTarget.selectionEnd,
    );
    if (event.currentTarget.value !== body || tokenKey(actual, owner) !== key) {
      setToken(actual && owner ? { owner, token: actual } : null);
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      setActive((highlighted + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length);
    } else if (event.key === 'Enter' || event.key === 'Tab') {
      const item = items[highlighted];
      if (item) {
        event.preventDefault();
        choose(item);
      }
    } else if (event.key === 'Escape') {
      event.preventDefault();
      current.current.key = null;
      setDismissed(key);
    }
  }
  return {
    open,
    items,
    sigil: selected?.sigil,
    active: highlighted,
    setActive: (index: number) => {
      if (index >= 0 && index < items.length) setActive(index);
    },
    choose,
    input,
    close,
    onKeyDown,
    partial: open && result?.value.partial === true,
    startComposition: () => {
      composing.current = true;
      close();
    },
    endComposition: (element: HTMLTextAreaElement) => {
      composing.current = false;
      input(element);
    },
  };
}
