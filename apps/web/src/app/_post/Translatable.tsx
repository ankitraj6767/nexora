'use client';

import { useCallback, useEffect, useRef, useState, useTransition } from 'react';
import { useLocale } from '@/i18n/client';
import type { TranslationView } from '@/lib/types';
import {
  AutoTranslateBudget,
  languageDisplayName,
  offersTranslation,
  providerDisplayName,
} from '@/lib/translation';
import { translateContent } from './translation-actions';
import { useTranslationSettings } from './TranslationSettings';

/**
 * Automatic translation for one page session: thirty requests, two at a time. Past that the manual control is
 * still there; see `AutoTranslateBudget`.
 */
const autoBudget = new AutoTranslateBudget(30, 2);

/** Translations already fetched this session, so scrolling back or toggling never asks twice. */
const fetched = new Map<string, TranslationView>();

/**
 * "See translation" around a post's or a comment's text (brief §56).
 *
 * Offered only when the deployment has a provider (`capabilities.translation`) and the text's language is known
 * and is not one the reader reads — otherwise this renders the original and nothing else, so there is never a
 * button that cannot work. The server re-checks that the reader may see the text before anything is sent to the
 * provider.
 *
 * With "Translate posts automatically" on, a surface that opts in (`automatic`) fetches the translation once the
 * text scrolls into view, within a per-session budget, and shows it with "See original" beside it.
 */
export function Translatable({
  targetType,
  targetId,
  language,
  automatic = false,
  children,
}: {
  targetType: 'POST' | 'COMMENT';
  targetId: string;
  /** The text's language tag (`PostView.language`; a comment uses its post's). */
  language?: string | null;
  /** Whether this surface translates on sight when the reader turned that on. Feeds do; threads do not. */
  automatic?: boolean;
  /** The original, rendered as it would be without translation. */
  children: React.ReactNode;
}) {
  const { t, formatLocale } = useLocale();
  const settings = useTranslationSettings();
  const offered = settings.enabled && offersTranslation(language, settings.reading);
  const key = `${targetType}:${targetId}`;

  const [translation, setTranslation] = useState<TranslationView | null>(
    () => fetched.get(key) ?? null,
  );
  const [showing, setShowing] = useState<'original' | 'translation'>(() =>
    fetched.has(key) && settings.automatic && automatic ? 'translation' : 'original',
  );
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const container = useRef<HTMLDivElement>(null);
  const requested = useRef(false);

  const load = useCallback(
    async (show: boolean) => {
      requested.current = true;
      setError(null);
      const result = await translateContent(targetType, targetId);
      if (result.ok && result.translation) {
        fetched.set(key, result.translation);
        setTranslation(result.translation);
        if (show) setShowing('translation');
      } else {
        requested.current = false;
        setError(result.error ?? t('translation.failed'));
      }
    },
    [key, targetType, targetId, t],
  );

  // Automatic translation, lazily: only once the text is on screen, and only within the session budget.
  useEffect(() => {
    if (!offered || !automatic || !settings.automatic || translation || requested.current) return;
    const node = container.current;
    if (!node || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting) || requested.current) return;
        observer.disconnect();
        requested.current = true;
        startTransition(async () => {
          const ran = await autoBudget.run(() => load(true));
          if (ran === null) requested.current = false;
        });
      },
      { rootMargin: '200px 0px' },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [offered, automatic, settings.automatic, translation, load]);

  if (!offered) {
    return <>{children}</>;
  }

  const seeTranslation = () => {
    if (translation) {
      setShowing('translation');
      return;
    }
    startTransition(() => load(true));
  };

  const source = languageDisplayName(translation?.sourceLanguage ?? language, formatLocale);
  const provider = providerDisplayName(translation?.provider ?? settings.provider);

  return (
    <div ref={container}>
      {showing === 'translation' && translation ? (
        <p lang={translation.targetLanguage} className="whitespace-pre-wrap text-base text-text">
          {translation.text}
        </p>
      ) : (
        children
      )}
      <div className="mt-4 flex flex-wrap items-center gap-x-6 gap-y-2 text-xs text-text-muted">
        {showing === 'translation' && translation ? (
          <>
            <span>
              {source
                ? t('translation.fromBy', { language: source, provider })
                : t('translation.by', { provider })}
            </span>
            <span aria-hidden="true">·</span>
            <button
              type="button"
              onClick={() => setShowing('original')}
              className="nx-focusable rounded-sm font-medium text-accent-text hover:underline"
            >
              {t('translation.seeOriginal')}
            </button>
          </>
        ) : (
          <button
            type="button"
            onClick={seeTranslation}
            disabled={pending}
            className="nx-focusable rounded-sm font-medium text-accent-text hover:underline disabled:opacity-60"
          >
            <span aria-live="polite">
              {pending ? t('translation.translating') : t('translation.see')}
            </span>
          </button>
        )}
        {error ? (
          <span role="alert" className="flex flex-wrap items-center gap-6 text-danger">
            {error}
            <button
              type="button"
              onClick={() => startTransition(() => load(true))}
              disabled={pending}
              className="nx-focusable rounded-sm font-medium text-accent-text hover:underline"
            >
              {t('common.retry')}
            </button>
          </span>
        ) : null}
      </div>
    </div>
  );
}
