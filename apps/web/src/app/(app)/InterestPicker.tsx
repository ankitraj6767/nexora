'use client';

import { useId, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import type { InterestTopic } from '@/lib/types';
import { useT } from '@/i18n/client';
import type { MessageKey, Translator } from '@/i18n/translate';
import en from '@/i18n/messages/en.json';
import { saveInterests } from './interests-actions';

/**
 * Choosing interests, for onboarding and settings.
 *
 * <h2>Grouped, and toggle buttons rather than checkboxes</h2>
 * The vocabulary (`GET /interests`) arrives in display order with a category per topic, so it is grouped by
 * category in that order. Each topic is a `button` with `aria-pressed` inside a labelled `group`: Tab reaches
 * each chip, Space or Enter toggles it, and a screen reader hears "Cricket, toggle button, pressed".
 *
 * <h2>Labels are this app's</h2>
 * The server carries keys only; the label comes from the `interests.topics` catalogue. A topic added after this
 * build shipped has no label here, so its key is shown tidied rather than hidden — hiding it would make the
 * picker disagree with what the account has chosen.
 *
 * <h2>The cap is the server's</h2>
 * `maxInterests` comes back with the caller's own list; past it the unchosen chips disable and say why, rather
 * than letting a save be refused.
 */
export function InterestPicker({
  topics,
  chosen: initialChosen,
  max,
  onSaved,
  saveLabel,
}: {
  topics: InterestTopic[];
  chosen: string[];
  max: number;
  /** Called after a successful save. Defaults to refreshing the route. */
  onSaved?: () => void | Promise<void>;
  saveLabel?: string;
}) {
  const t = useT();
  const id = useId();
  const router = useRouter();
  const [chosen, setChosen] = useState<string[]>(initialChosen);
  const [saved, setSaved] = useState<string[]>(initialChosen);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const groups = new Map<string, InterestTopic[]>();
  for (const topic of [...topics].sort((a, b) => a.sortOrder - b.sortOrder)) {
    const list = groups.get(topic.category) ?? [];
    list.push(topic);
    groups.set(topic.category, list);
  }
  const full = chosen.length >= max;
  const dirty = chosen.length !== saved.length || chosen.some((key) => !saved.includes(key));

  function toggle(key: string) {
    setNotice(null);
    setChosen((current) =>
      current.includes(key)
        ? current.filter((candidate) => candidate !== key)
        : current.length >= max
          ? current
          : [...current, key],
    );
  }

  function save() {
    setError(null);
    setNotice(null);
    startTransition(async () => {
      const result = await saveInterests(chosen);
      if (result.ok) {
        const confirmed = result.interests?.interests.map((row) => row.key) ?? chosen;
        setChosen(confirmed);
        setSaved(confirmed);
        setNotice(t('interests.saved'));
        if (onSaved) {
          await onSaved();
        } else {
          router.refresh();
        }
      } else {
        setError(result.error ?? t('interests.saveFailed'));
      }
    });
  }

  return (
    <div className="space-y-16">
      <p id={`${id}-count`} className="text-xs text-text-muted" aria-live="polite">
        {t('interests.count', { count: chosen.length, max })}
        {full ? ` ${t('interests.full')}` : ''}
      </p>

      {[...groups.entries()].map(([category, list]) => (
        <div
          key={category}
          role="group"
          aria-labelledby={`${id}-${category}`}
          aria-describedby={`${id}-count`}
          className="nx-card p-16"
        >
          <h2 id={`${id}-${category}`} className="mb-8 text-sm font-semibold text-text">
            {categoryLabel(t, category)}
          </h2>
          <ul className="flex flex-wrap gap-8">
            {list.map((topic) => {
              const pressed = chosen.includes(topic.key);
              return (
                <li key={topic.key}>
                  <button
                    type="button"
                    aria-pressed={pressed}
                    onClick={() => toggle(topic.key)}
                    disabled={!pressed && full}
                    title={
                      topic.hashtags.length > 0
                        ? topic.hashtags.map((tag) => `#${tag}`).join(' ')
                        : undefined
                    }
                    className={`nx-focusable min-h-tap rounded-full border px-12 text-sm transition-colors duration-fast disabled:opacity-50 ${
                      pressed
                        ? 'border-accent bg-accent-subtle font-semibold text-accent-text'
                        : 'border-border text-text hover:bg-surface-hover'
                    }`}
                  >
                    {pressed ? <span aria-hidden="true">✓ </span> : null}
                    {topicLabel(t, topic.key)}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ))}

      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      {notice ? (
        <p aria-live="polite" className="text-sm text-text-muted">
          {notice}
        </p>
      ) : null}

      <div className="flex justify-end">
        <button
          type="button"
          onClick={save}
          disabled={isPending || (!dirty && !onSaved)}
          className="nx-btn-primary px-20"
        >
          <span aria-live="polite">
            {isPending ? t('common.saving') : (saveLabel ?? t('common.save'))}
          </span>
        </button>
      </div>
    </div>
  );
}

function tidy(key: string): string {
  const words = key.replace(/[-_]+/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function topicLabel(t: Translator, key: string): string {
  return Object.prototype.hasOwnProperty.call(en.interests.topics, key)
    ? t(`interests.topics.${key}` as MessageKey)
    : tidy(key);
}

function categoryLabel(t: Translator, category: string): string {
  return Object.prototype.hasOwnProperty.call(en.interests.categories, category)
    ? t(`interests.categories.${category}` as MessageKey)
    : tidy(category);
}
