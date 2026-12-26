'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { CommunityRuleView } from '@/lib/types';
import { useT } from '@/i18n/client';
import { useReactionViewer } from '@/app/_post/reactions';
import {
  exactRuleReceipt,
  exactRules,
  MAX_COMMUNITY_RULES,
  ruleDraft,
  sameRules,
  type RuleDraft,
} from '@/lib/community-rule-receipt';
import { addRule, editRule, removeRule } from '../../../communities/community-actions';
import { useCommunityManageScope } from './CommunityManageScope';

type Editor = { kind: 'add' | 'edit'; id?: string; draft: RuleDraft };
const emptyDraft = { title: '', description: '' };
export function RulesEditor({
  communityId,
  slug,
  viewerId,
  rules,
}: {
  communityId: string;
  slug: string;
  viewerId: string;
  rules: CommunityRuleView[] | null;
}) {
  const t = useT(),
    router = useRouter(),
    active = useReactionViewer(),
    manage = useCommunityManageScope();
  const [baseline, setBaseline] = useState(() => exactRules(rules));
  const [editor, setEditor] = useState<Editor>({ kind: 'add', draft: emptyDraft });
  const [removing, setRemoving] = useState<string | null>(null);
  const [pending, setPending] = useState(false),
    [unknown, setUnknown] = useState(false);
  const [error, setError] = useState<string | null>(null),
    [saved, setSaved] = useState(false);
  const source = exactRules(rules);
  const known = useRef<CommunityRuleView[][]>(baseline ? [baseline] : []);
  const current = useRef(baseline),
    lock = useRef(false),
    terminal = useRef(false),
    retired = useRef(false),
    mounted = useRef(false);
  const initial = useRef(JSON.stringify([communityId, slug, viewerId]));
  if (active !== viewerId || initial.current !== JSON.stringify([communityId, slug, viewerId]))
    retired.current = true;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  if (source && baseline && sameRules(source, baseline)) known.current = [baseline];
  const stale = Boolean(
    source &&
      baseline &&
      !sameRules(source, baseline) &&
      !known.current.some((value) => sameRules(value, source)),
  );
  const unavailable = !source || !baseline;
  const frozen = pending || unknown || stale || unavailable;
  const reviewHref = `/c/${encodeURIComponent(slug)}/manage#rules-editor-heading`;
  if (retired.current) return null;
  const visible = baseline ?? [];
  const atCap = visible.length >= MAX_COMMUNITY_RULES;
  const draft = ruleDraft(editor.draft);
  const target = editor.kind === 'edit' ? visible.find((r) => r.id === editor.id) : undefined;
  const changed =
    editor.kind === 'add' ||
    Boolean(
      target &&
        draft &&
        (target.title !== draft.title || (target.description ?? '') !== draft.description),
    );

  function run(kind: 'add' | 'edit' | 'remove', id?: string) {
    if (
      !baseline ||
      frozen ||
      lock.current ||
      terminal.current ||
      retired.current ||
      !sameRules(current.current, baseline) ||
      !manage?.begin()
    )
      return;
    const selected =
      kind === 'edit' || kind === 'remove' ? baseline.find((r) => r.id === id) : undefined;
    const command =
      kind === 'add' && draft && !atCap
        ? { kind, draft }
        : kind === 'edit' && draft && selected && changed && target?.id === selected.id
          ? { kind, draft, selected }
          : kind === 'remove' && selected
            ? { kind, selected }
            : null;
    if (!command) {
      manage.release();
      return;
    }
    lock.current = true;
    setPending(true);
    setSaved(false);
    setError(null);
    const scope = { communityId, slug, viewerId, base: baseline };
    void (async () => {
      try {
        const result =
          command.kind === 'add'
            ? await addRule(scope, command.draft)
            : command.kind === 'edit'
              ? await editRule(scope, command.selected.id, command.draft)
              : await removeRule(scope, command.selected.id);
        if (!mounted.current || retired.current) return;
        let next: CommunityRuleView[] | null = null;
        if (result.ok) {
          if (command.kind === 'remove') {
            next = exactRules(baseline.filter((r) => r.id !== command.selected.id));
          } else {
            const receipt = exactRuleReceipt(
              baseline,
              result.rule,
              command.draft,
              command.kind === 'edit' ? command.selected : undefined,
            );
            if (receipt) {
              next = exactRules(
                command.kind === 'edit'
                  ? baseline.map((r) => (r.id === command.selected.id ? receipt : r))
                  : [...baseline, receipt],
              );
            }
          }
          if (next) {
            known.current = [...known.current.slice(-8), baseline, next];
            current.current = next;
            setBaseline(next);
            setRemoving(null);
            if (command.kind !== 'remove' || editor.id === command.selected.id)
              setEditor({ kind: 'add', draft: emptyDraft });
            setSaved(true);
            // The exact receipt is applied before the independent authorized route read. A stale Flight
            // snapshot is not allowed to erase the confirmed result.
            try {
              router.refresh();
            } catch {
              /* A manual review remains available. */
            }
            return;
          }
        }
        if (result.ok || result.unconfirmed) {
          terminal.current = true;
          setUnknown(true);
          setError(t('communityManage.rules.unconfirmed'));
        } else setError(result.error ?? t('communities.actionFailed'));
      } catch {
        if (mounted.current && !retired.current) {
          terminal.current = true;
          setUnknown(true);
          setError(t('communityManage.rules.unconfirmed'));
        }
      } finally {
        lock.current = false;
        manage.release();
        if (mounted.current && !retired.current) setPending(false);
      }
    })();
  }

  return (
    <section aria-labelledby="rules-editor-heading" className="space-y-8">
      <h2 id="rules-editor-heading" className="text-base font-semibold text-text">
        {t('communityManage.rules.title')}
      </h2>
      <p className="text-xs text-text-subtle">{t('communityManage.rules.intro')}</p>
      {unavailable || stale || unknown ? (
        <div role="alert" className="nx-card p-12 space-y-4">
          <p>
            {unavailable
              ? t('communityManage.rules.unavailable')
              : stale
                ? t('communityManage.rules.changed')
                : t('communityManage.rules.unconfirmed')}
          </p>
          <a
            href={reviewHref}
            className="nx-btn-secondary"
            onClick={(event) => {
              if (
                event.button !== 0 ||
                event.metaKey ||
                event.ctrlKey ||
                event.shiftKey ||
                event.altKey
              )
                return;
              event.preventDefault();
              // A same-page hash change is not a read. Preserve the intended review target and explicitly
              // reload the ordinary document, without releasing the uncertain write lock or repeating it.
              try {
                window.history.replaceState(window.history.state, '', reviewHref);
              } finally {
                window.location.reload();
              }
            }}
          >
            {t('communityManage.rules.review')}
          </a>
        </div>
      ) : null}
      {saved && !unknown && !stale && !unavailable ? (
        <p role="status" className="text-xs text-text-muted">
          {t('communityManage.rules.saved')}
        </p>
      ) : null}
      {baseline ? (
        <fieldset disabled={frozen} className="space-y-8 border-0 p-0 min-w-0">
          {visible.length > 0 ? (
            <ul className="nx-card divide-y divide-border">
              {visible.map((rule) => (
                <li key={rule.id} className="flex flex-wrap items-start gap-12 p-12">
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
                    <div className="w-full sm:w-auto space-y-4 sm:text-end">
                      <p className="text-2xs text-text">
                        {t('communityManage.rules.removeConfirm', { number: rule.sortOrder })}
                      </p>
                      <div className="flex flex-wrap items-center gap-4">
                        <button
                          type="button"
                          onClick={() => run('remove', rule.id)}
                          className="nx-btn-danger px-8 text-2xs"
                        >
                          {pending ? t('communityManage.rules.removing') : t('common.remove')}
                        </button>
                        <button
                          type="button"
                          onClick={() => setRemoving(null)}
                          className="nx-btn-ghost px-8 text-2xs"
                        >
                          {t('communities.keep')}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex flex-wrap items-center gap-4">
                      <button
                        type="button"
                        className="nx-focusable px-8 text-2xs text-accent-text"
                        aria-label={t('communityManage.rules.editLabel', {
                          number: rule.sortOrder,
                          title: rule.title,
                        })}
                        onClick={() => {
                          setRemoving(null);
                          setEditor({
                            kind: 'edit',
                            id: rule.id,
                            draft: { title: rule.title, description: rule.description ?? '' },
                          });
                          setSaved(false);
                          setError(null);
                        }}
                      >
                        {t('communityManage.rules.edit')}
                      </button>
                      <button
                        type="button"
                        onClick={() => setRemoving(rule.id)}
                        aria-label={t('communityManage.rules.removeLabel', {
                          number: rule.sortOrder,
                          title: rule.title,
                        })}
                        className="nx-focusable px-8 text-2xs text-danger"
                      >
                        {t('common.remove')}
                      </button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="nx-card p-24 text-center text-sm text-text-muted">
              {t('communityManage.rules.empty')}
            </p>
          )}
          {visible.length > 0 ? (
            <p className="text-2xs text-text-subtle">{t('communityManage.rules.numbersNote')}</p>
          ) : null}
          <form
            onSubmit={(event) => {
              event.preventDefault();
              run(editor.kind, editor.id);
            }}
            className="nx-card space-y-8 p-16"
          >
            <div>
              <label htmlFor="rule-title" className="nx-label">
                {editor.kind === 'edit'
                  ? t('communityManage.rules.editTitle')
                  : t('communityManage.rules.newRule')}
              </label>
              <input
                id="rule-title"
                value={editor.draft.title}
                onChange={(event) =>
                  setEditor({ ...editor, draft: { ...editor.draft, title: event.target.value } })
                }
                maxLength={160}
                disabled={editor.kind === 'add' && atCap}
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
                value={editor.draft.description}
                onChange={(event) =>
                  setEditor({
                    ...editor,
                    draft: { ...editor.draft, description: event.target.value },
                  })
                }
                rows={2}
                maxLength={1000}
                disabled={editor.kind === 'add' && atCap}
                className="nx-input resize-none"
              />
            </div>
            <div className="flex flex-wrap items-center gap-8">
              <button
                type="submit"
                disabled={frozen || !draft || !changed || (editor.kind === 'add' && atCap)}
                className="nx-btn-secondary"
              >
                {editor.kind === 'edit'
                  ? t('communityManage.rules.saveEdit')
                  : pending
                    ? t('communityManage.rules.adding')
                    : t('communityManage.rules.add')}
              </button>
              {editor.kind === 'edit' ? (
                <button
                  type="button"
                  className="nx-btn-ghost"
                  onClick={() => setEditor({ kind: 'add', draft: emptyDraft })}
                >
                  {t('common.cancel')}
                </button>
              ) : null}
              <p className="text-xs text-text-subtle">
                {atCap
                  ? t('communityManage.rules.atCap', { max: MAX_COMMUNITY_RULES })
                  : t('communityManage.rules.count', {
                      count: visible.length,
                      max: MAX_COMMUNITY_RULES,
                    })}
              </p>
            </div>
          </form>
        </fieldset>
      ) : null}
      {error && !unknown ? (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}
    </section>
  );
}
