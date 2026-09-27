'use client';

import { useEffect, useId, useMemo, useState } from 'react';
import { useT } from '@/i18n/client';
import { Dialog } from '../../_ui/Dialog';
import { Avatar } from '../Avatar';
import { audienceCandidates, type AudienceCandidate } from '../actions';

/**
 * Picks the people a `CUSTOM` post is shown to, from the author's friends and followers.
 *
 * Loaded the first time it opens (`audienceCandidates`), filtered locally by name or handle — the list is the
 * author's own graph and already on the client, so a server search per keystroke would buy nothing.
 *
 * The selection lives in the composer (hidden `customAudienceUserIds` inputs), so closing this dialog keeps
 * it and reopening shows it. An empty selection is allowed and said plainly: the server treats it as "only
 * me", not as a mistake to widen.
 */
export function CustomAudiencePicker({
  open,
  onClose,
  selected,
  onChange,
}: {
  open: boolean;
  onClose: () => void;
  selected: { userId: string; name: string }[];
  onChange: (next: { userId: string; name: string }[]) => void;
}) {
  const t = useT();
  const filterId = useId();
  const [people, setPeople] = useState<AudienceCandidate[] | null | 'error'>(null);
  const [filter, setFilter] = useState('');

  useEffect(() => {
    // Loaded on first open; "Try again" resets to null, which loads again.
    if (!open || people !== null) {
      return;
    }
    void audienceCandidates().then((result) =>
      setPeople(result.ok && result.people ? result.people : 'error'),
    );
  }, [open, people]);

  const chosen = useMemo(() => new Set(selected.map((person) => person.userId)), [selected]);
  const visible = useMemo(() => {
    if (!Array.isArray(people)) return [];
    const needle = filter.trim().toLocaleLowerCase();
    return needle === ''
      ? people
      : people.filter(
          (person) =>
            person.name.toLocaleLowerCase().includes(needle) ||
            person.handle.toLocaleLowerCase().includes(needle),
        );
  }, [people, filter]);

  const toggle = (person: AudienceCandidate) => {
    onChange(
      chosen.has(person.userId)
        ? selected.filter((entry) => entry.userId !== person.userId)
        : [...selected, { userId: person.userId, name: person.name }],
    );
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t('composer.customTitle')}
      description={t('composer.customHelp')}
    >
      <div className="space-y-12">
        <p className="text-sm text-text" aria-live="polite">
          {selected.length === 0
            ? t('composer.customNone')
            : t('composer.customCount', { count: selected.length })}
        </p>

        {people === null ? (
          <div className="space-y-8" aria-busy="true">
            <span className="sr-only">{t('composer.customLoading')}</span>
            <div className="nx-skeleton h-40 w-full" />
            <div className="nx-skeleton h-40 w-full" />
            <div className="nx-skeleton h-40 w-full" />
          </div>
        ) : people === 'error' ? (
          <div role="alert" className="space-y-8">
            <p className="text-sm text-text">{t('composer.customLoadError')}</p>
            <button type="button" className="nx-btn-secondary" onClick={() => setPeople(null)}>
              {t('common.retry')}
            </button>
          </div>
        ) : people.length === 0 ? (
          <p className="text-sm text-text-muted">{t('composer.customEmpty')}</p>
        ) : (
          <>
            <div>
              <label htmlFor={filterId} className="nx-label">
                {t('composer.customFilter')}
              </label>
              <input
                id={filterId}
                type="search"
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
                className="nx-input"
                autoComplete="off"
              />
            </div>
            <fieldset>
              <legend className="sr-only">{t('composer.customTitle')}</legend>
              <ul className="max-h-[45vh] divide-y divide-border overflow-y-auto">
                {visible.map((person) => (
                  <li key={person.userId}>
                    <label className="flex min-h-tap cursor-pointer items-center gap-12 px-4 py-8 hover:bg-surface-hover">
                      <input
                        type="checkbox"
                        checked={chosen.has(person.userId)}
                        onChange={() => toggle(person)}
                        className="nx-focusable h-16 w-16 accent-accent"
                      />
                      <Avatar displayName={person.name} size="sm" />
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-medium text-text">
                          {person.name}
                        </span>
                        <span className="block truncate text-xs text-text-muted" dir="ltr">
                          @{person.handle}
                        </span>
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
            </fieldset>
          </>
        )}

        <div className="flex justify-end border-t border-border pt-12">
          <button type="button" className="nx-btn-primary" onClick={onClose}>
            {t('common.done')}
          </button>
        </div>
      </div>
    </Dialog>
  );
}
