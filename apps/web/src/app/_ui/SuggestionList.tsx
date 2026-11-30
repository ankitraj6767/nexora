'use client';

import { useLocale } from '@/i18n/client';
import { Avatar } from '../(app)/Avatar';
import type { Suggestion } from './suggest-actions';

/**
 * The listbox half of a combobox: people and/or hashtags, one of them "active".
 *
 * The owning input keeps DOM focus and points `aria-activedescendant` at the active option's id, so a screen
 * reader announces each option as the arrow keys move without focus ever leaving the text. Options are
 * chosen with `onMouseDown` + `preventDefault` rather than `onClick`, so pressing one does not blur the input
 * first — which would close the list before the click registered.
 */
export function SuggestionList({
  id,
  suggestions,
  active,
  onChoose,
  onHover,
  label,
  className = '',
}: {
  id: string;
  suggestions: Suggestion[];
  active: number;
  onChoose: (suggestion: Suggestion) => void;
  onHover: (index: number) => void;
  label: string;
  className?: string;
}) {
  const { t } = useLocale();
  return (
    <ul
      id={id}
      role="listbox"
      aria-label={label}
      className={`z-popover max-h-[280px] overflow-y-auto rounded-lg border border-border bg-surface-raised p-4 shadow-lg ${className}`}
    >
      {suggestions.map((suggestion, index) => (
        <li
          key={`${suggestion.kind}-${suggestion.id}`}
          id={optionId(id, index)}
          role="option"
          aria-selected={index === active}
          onMouseDown={(event) => {
            event.preventDefault();
            onChoose(suggestion);
          }}
          // A list can appear under an idle pointer. Only actual pointer movement should
          // replace the selection announced to someone typing or using the arrows.
          onMouseMove={() => onHover(index)}
          className={`flex min-h-tap cursor-pointer items-center gap-8 rounded-md px-8 ${
            index === active ? 'bg-accent-subtle' : 'hover:bg-surface-hover'
          }`}
        >
          {suggestion.kind === 'user' ? (
            <>
              <Avatar displayName={suggestion.name} size="sm" />
              <span className="min-w-0">
                <span className="block truncate text-sm font-medium text-text">
                  {suggestion.name}
                  {suggestion.verified ? (
                    <span className="ms-4 text-accent" aria-label={t('common.verified')}>
                      ✓
                    </span>
                  ) : null}
                </span>
                <span className="block truncate text-xs text-text-muted" dir="ltr">
                  @{suggestion.handle}
                </span>
              </span>
            </>
          ) : (
            <>
              <span
                aria-hidden="true"
                className="flex size-32 shrink-0 items-center justify-center rounded-full bg-surface-sunken text-sm font-semibold text-text-muted"
              >
                #
              </span>
              <span className="min-w-0">
                <span className="block truncate text-sm font-medium text-text">
                  #{suggestion.tag}
                </span>
                <span className="block truncate text-xs text-text-muted">
                  {t('composer.hashtagPosts', { count: suggestion.posts })}
                </span>
              </span>
            </>
          )}
        </li>
      ))}
    </ul>
  );
}

export function optionId(listId: string, index: number): string {
  return `${listId}-option-${index}`;
}
