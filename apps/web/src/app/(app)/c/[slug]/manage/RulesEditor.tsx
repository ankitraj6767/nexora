'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import type { CommunityRuleView } from '@/lib/types';
import { useT } from '@/i18n/client';
import { addRule, removeRule } from '../../../communities/community-actions';

/** The server's cap. Surfaced so the limit is visible before it is hit. */
const MAX_RULES = 20;

/**
 * Adding and removing rules.
 *
 * <h2>Numbers are the server's, and gaps are correct</h2>
 * Every row shows `sortOrder`, never its index in this array. Removing a rule does **not** renumber the others,
 * deliberately: past moderation decisions cite rules by position, so renumbering would make a decision that said
 * "removed under rule 3" point at a different rule. A gap is cosmetic; a decision that misquotes its own grounds
 * is not.
 *
 * That is worth surfacing rather than hiding, because an owner who deletes rule 2 and sees 1, 3, 4 will otherwise
 * report it as a bug. The note under the list explains it in one sentence.
 *
 * <h2>There is no reorder and no edit-in-place here</h2>
 * The API has a PATCH for a rule, so editing is possible and this component does not offer it — that is a gap
 * rather than a decision, and it is recorded as one in `TODO.md`. There is deliberately no reorder: the API
 * exposes no way to change `sortOrder`, so a drag handle would be a control with nothing behind it.
 */
export function RulesEditor({
  communityId,
  slug,
  rules,
}: {
  communityId: string;
  slug: string;
  rules: CommunityRuleView[];
}) {
  const t = useT();
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const router = useRouter();

  const atCap = rules.length >= MAX_RULES;

  function run(action: () => Promise<{ ok: boolean; error?: string }>, onDone?: () => void) {
    setError(null);
    startTransition(async () => {
      const result = await action();
      if (result.ok) {
        onDone?.();
        router.refresh();
      } else {
        setError(result.error ?? t('communities.actionFailed'));
      }
    });
  }

  return (
    <section aria-labelledby="rules-editor-heading" className="space-y-8">
      <h2 id="rules-editor-heading" className="text-base font-semibold text-text">
        {t('communityManage.rules.title')}
      </h2>
      <p className="text-xs text-text-subtle">{t('communityManage.rules.intro')}</p>

      {rules.length > 0 ? (
        <ul className="nx-card divide-y divide-border">
          {rules.map((rule) => (
            <li key={rule.id} className="flex items-start gap-12 p-12">
              <span
                aria-hidden="true"
                className="shrink-0 text-sm font-semibold tabular-nums text-text-subtle"
              >
                {rule.sortOrder}.
              </span>
              <div className="min-w-0 flex-1">
                <h3 className="text-sm font-semibold text-text">
                  <span className="sr-only">
                    {t('communityManage.rules.ruleLabel', { number: rule.sortOrder })}{' '}
                  </span>
                  {rule.title}
                </h3>
                {rule.description ? (
                  <p className="mt-2 whitespace-pre-wrap break-words text-xs text-text-muted">
                    {rule.description}
                  </p>
                ) : null}
              </div>

              {removing === rule.id ? (
                <div className="shrink-0 space-y-4 text-end">
                  <p className="text-2xs text-text">
                    {t('communityManage.rules.removeConfirm', { number: rule.sortOrder })}
                  </p>
                  <div className="flex items-center justify-end gap-4">
                    <button
                      type="button"
                      onClick={() =>
                        run(
                          () => removeRule(communityId, slug, rule.id),
                          () => setRemoving(null),
                        )
                      }
                      disabled={isPending}
                      className="nx-btn-danger px-8 text-2xs"
                    >
                      {isPending ? t('communityManage.rules.removing') : t('common.remove')}
                    </button>
                    <button
                      type="button"
                      onClick={() => setRemoving(null)}
                      disabled={isPending}
                      className="nx-btn-ghost px-8 text-2xs"
                    >
                      {t('communities.keep')}
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setRemoving(rule.id)}
                  aria-label={t('communityManage.rules.removeLabel', {
                    number: rule.sortOrder,
                    title: rule.title,
                  })}
                  className="nx-focusable shrink-0 rounded-sm px-8 text-2xs text-danger hover:underline"
                >
                  {t('common.remove')}
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="nx-card p-24 text-center text-sm text-text-muted">
          {t('communityManage.rules.empty')}
        </p>
      )}

      {rules.length > 0 ? (
        <p className="text-2xs text-text-subtle">{t('communityManage.rules.numbersNote')}</p>
      ) : null}

      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (title.trim() === '' || isPending) {
            return;
          }
          run(
            () => addRule(communityId, slug, title, description),
            () => {
              setTitle('');
              setDescription('');
            },
          );
        }}
        className="nx-card space-y-8 p-16"
      >
        <div>
          <label htmlFor="rule-title" className="nx-label">
            {t('communityManage.rules.newRule')}
          </label>
          <input
            id="rule-title"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            maxLength={160}
            disabled={atCap}
            placeholder={t('communityManage.rules.newRulePlaceholder')}
            className="nx-input"
          />
        </div>
        <div>
          <label htmlFor="rule-description" className="nx-label">
            {t('communityManage.rules.detail')}
          </label>
          <textarea
            id="rule-description"
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            rows={2}
            maxLength={1000}
            disabled={atCap}
            className="nx-input resize-none"
          />
        </div>

        <div className="flex items-center gap-8">
          <button
            type="submit"
            disabled={isPending || atCap || title.trim() === ''}
            className="nx-btn-secondary"
          >
            {isPending ? t('communityManage.rules.adding') : t('communityManage.rules.add')}
          </button>
          <p className="text-2xs text-text-subtle">
            {atCap
              ? t('communityManage.rules.atCap', { max: MAX_RULES })
              : t('communityManage.rules.count', { count: rules.length, max: MAX_RULES })}
          </p>
        </div>
      </form>

      {error ? (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}
    </section>
  );
}
