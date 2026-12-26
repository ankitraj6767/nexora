'use client';

import { useId, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { JUSTIFICATION_MIN, REASON_MAX } from '@/lib/limits';
import type { ActionResult } from '@/lib/action-result';
import type { FlagRule, FlagRuleDimension, FlagRuleOperator, FlagView } from '@/lib/types';
import { ConfirmButton, Feedback } from '../Confirm';
import { reloadFlagRules, saveRules } from './actions';
import {
  DIMENSIONS,
  OPERATOR_LABELS,
  describeRule,
  dimensionOf,
  ruleProblem,
  splitValues,
} from './rules';

/** One row being edited: the values stay as typed text until saved, so a half-typed list is not reformatted. */
interface Draft {
  key: number;
  dimension: FlagRuleDimension;
  operator: FlagRuleOperator;
  text: string;
  result: boolean;
}

const draftOf = (rule: FlagRule, key: number): Draft => ({
  key,
  dimension: rule.dimension,
  operator: rule.operator,
  text: rule.values.join('\n'),
  result: rule.result,
});
const ruleOf = (draft: Draft): FlagRule => ({
  dimension: draft.dimension,
  operator: draft.operator,
  values: splitValues(draft.text),
  result: draft.result,
});

/**
 * Edits one flag's targeting rules.
 *
 * <h2>The list is the unit</h2>
 * Rules are evaluated top to bottom and the first match decides; the percentage applies only when nothing
 * matches. So reordering is a real edit (the move buttons), and the save replaces the whole list — which is
 * also what the server stores. The confirmation restates the list as sentences in order, because the failure
 * mode is a deny rule landing below the allow it was meant to override.
 *
 * <h2>Validation is mirrored, not owned</h2>
 * Each row says what is wrong as it is typed, and the server's per-rule field errors (`rules[2].values`) land
 * on the row they are about.
 */
export function RulesEditor({ flag, initial }: { flag: FlagView; initial: FlagRule[] }) {
  const baseId = useId();
  const [reviewed, setReviewed] = useState<{
    source: FlagView;
    flag: FlagView;
    initial: FlagRule[];
    rules: FlagRule[];
  } | null>(null);
  const current = reviewed?.source === flag ? reviewed.flag : flag;
  const saved = reviewed?.initial === initial ? reviewed.rules : initial;
  const router = useRouter();
  const inFlight = useRef(false),
    locked = useRef(false);
  const [blocked, setBlocked] = useState(false),
    [busy, setBusy] = useState(false);
  const [review, setReview] = useState<ActionResult | null>(null);
  // Row keys are positions at first render (identical on server and client, so the ids hydrate), then a
  // counter for rows added or reloaded afterwards.
  const nextKey = useRef(initial.length);
  const [drafts, setDrafts] = useState<Draft[]>(() =>
    initial.map((rule, index) => draftOf(rule, index)),
  );
  const fresh = (rule: FlagRule) => draftOf(rule, nextKey.current++);
  const [note, setNote] = useState('');
  const [result, setResult] = useState<ActionResult | null>(null);

  const rules = drafts.map(ruleOf);
  const problems = rules.map(ruleProblem);
  const valid = problems.every((problem) => problem === null) && rules.length <= 50;
  const changed = JSON.stringify(rules) !== JSON.stringify(saved);
  const noteReady = note.trim().length >= JUSTIFICATION_MIN;

  const update = (key: number, patch: Partial<Draft>) =>
    setDrafts((current) =>
      current.map((draft) => {
        if (draft.key !== key) {
          return draft;
        }
        const next = { ...draft, ...patch };
        // Changing the dimension resets an operator it cannot use to the dimension's first.
        const allowed = dimensionOf(next.dimension).operators;
        return allowed.includes(next.operator) ? next : { ...next, operator: allowed[0] ?? 'IN' };
      }),
    );
  const move = (index: number, by: -1 | 1) =>
    setDrafts((current) => {
      const target = index + by;
      if (target < 0 || target >= current.length) {
        return current;
      }
      const copy = current.slice();
      const [moved] = copy.splice(index, 1);
      if (moved) {
        copy.splice(target, 0, moved);
      }
      return copy;
    });
  const remove = (key: number) => setDrafts((current) => current.filter((d) => d.key !== key));
  const add = (rule: FlagRule) => {
    const draft = fresh(rule);
    setDrafts((current) => [...current, draft]);
  };

  const readCurrent = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setReview(null);
    try {
      const response = await reloadFlagRules(current);
      if (!response.flag || !response.saved) {
        setReview({ error: response.error ?? 'Current targeting rules could not be read.' });
        return;
      }
      setReviewed({ source: flag, flag: response.flag, initial, rules: response.saved.rules });
      setReview({
        success:
          'Current targeting rules read. Compare the stored list and retained draft before deciding.',
      });
      locked.current = false;
      setBlocked(false);
      router.refresh();
    } catch {
      setReview({ error: 'Current targeting rules could not be read. Try the read again.' });
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };
  const apply = async () => {
    if (inFlight.current || locked.current) return;
    inFlight.current = true;
    setBusy(true);
    setReview(null);
    setResult(null);
    try {
      const outcome = await saveRules(current, saved, rules, note);
      setResult(outcome);
      if (outcome.check) {
        locked.current = true;
        setBlocked(true);
      }
      if (outcome.saved && outcome.success) {
        const stored = outcome.saved.rules;
        const updated = {
          ...current,
          ruleCount: stored.length,
          fullyRolledOut: current.enabled && current.rolloutPercent === 100 && stored.length === 0,
        };
        setReviewed({ source: flag, flag: updated, initial, rules: stored });
        setDrafts(stored.map(fresh));
        setNote('');
        router.refresh();
      }
    } catch {
      locked.current = true;
      setBlocked(true);
      setResult({
        error:
          'The targeting change could not be confirmed. Read current targeting rules before another decision.',
      });
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  const serverError = (index: number): string | undefined => {
    const errors = result?.fieldErrors;
    if (!errors) {
      return undefined;
    }
    return (
      Object.entries(errors)
        .filter(([field]) => field === `rules[${index}]` || field.startsWith(`rules[${index}].`))
        .map(([, message]) => message)
        .join(' ') || undefined
    );
  };

  return (
    <div className="space-y-12">
      <Feedback result={result} />
      {review ? <Feedback result={review} /> : null}
      {blocked ? (
        <button
          className="nx-btn-secondary"
          type="button"
          disabled={busy}
          onClick={() => void readCurrent()}
        >
          Read current targeting rules
        </button>
      ) : null}
      {reviewed && review?.success ? (
        <div className="rounded-md border border-border p-12 text-xs text-text-muted">
          <p>Current stored rules, in evaluation order:</p>
          {saved.length === 0 ? (
            <p>No targeting rules.</p>
          ) : (
            <ol className="list-decimal pl-16">
              {saved.map((rule, index) => (
                <li key={index}>{describeRule(rule)}</li>
              ))}
            </ol>
          )}
        </div>
      ) : null}
      <p className="text-xs text-text-muted">
        Evaluated top to bottom; the first rule that matches decides. When none matches, the rollout
        percentage ({current.rolloutPercent}%) decides. The master switch overrides everything.
      </p>

      {drafts.length === 0 ? (
        <p className="rounded-md border border-dashed border-border p-12 text-sm text-text-muted">
          No rules. Everybody gets the rollout percentage.
        </p>
      ) : (
        <ol className="space-y-8" aria-label={`Targeting rules for ${flag.key}`}>
          {drafts.map((draft, index) => {
            const dimension = dimensionOf(draft.dimension);
            const rowId = `${baseId}-${draft.key}`;
            const problem = problems[index];
            const fromServer = serverError(index);
            const message = fromServer ?? problem;
            return (
              <li key={draft.key} className="rounded-md border border-border p-12">
                <div className="flex flex-wrap items-end gap-8">
                  <span className="nx-num text-xs text-text-subtle" aria-hidden="true">
                    {index + 1}.
                  </span>
                  <div>
                    <label htmlFor={`${rowId}-dimension`} className="nx-label">
                      Match on
                    </label>
                    <select
                      id={`${rowId}-dimension`}
                      className="nx-input"
                      value={draft.dimension}
                      onChange={(event) =>
                        update(draft.key, { dimension: event.target.value as FlagRuleDimension })
                      }
                    >
                      {DIMENSIONS.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor={`${rowId}-operator`} className="nx-label">
                      Comparison
                    </label>
                    <select
                      id={`${rowId}-operator`}
                      className="nx-input"
                      value={draft.operator}
                      onChange={(event) =>
                        update(draft.key, { operator: event.target.value as FlagRuleOperator })
                      }
                    >
                      {dimension.operators.map((operator) => (
                        <option key={operator} value={operator}>
                          {OPERATOR_LABELS[operator]}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor={`${rowId}-result`} className="nx-label">
                      Then
                    </label>
                    <select
                      id={`${rowId}-result`}
                      className="nx-input"
                      value={draft.result ? 'on' : 'off'}
                      onChange={(event) =>
                        update(draft.key, { result: event.target.value === 'on' })
                      }
                    >
                      <option value="on">turn it on</option>
                      <option value="off">turn it off</option>
                    </select>
                  </div>
                  <div className="ml-auto flex gap-4">
                    <button
                      type="button"
                      className="nx-btn-ghost min-h-tap px-8"
                      onClick={() => move(index, -1)}
                      disabled={index === 0}
                      aria-label={`Move rule ${index + 1} up`}
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      className="nx-btn-ghost min-h-tap px-8"
                      onClick={() => move(index, 1)}
                      disabled={index === drafts.length - 1}
                      aria-label={`Move rule ${index + 1} down`}
                    >
                      ↓
                    </button>
                    <button
                      type="button"
                      className="nx-btn-ghost min-h-tap px-8 text-danger"
                      onClick={() => remove(draft.key)}
                      aria-label={`Remove rule ${index + 1}`}
                    >
                      Remove
                    </button>
                  </div>
                </div>
                <div className="mt-8">
                  <label htmlFor={`${rowId}-values`} className="nx-label">
                    Values
                  </label>
                  <textarea
                    id={`${rowId}-values`}
                    className="nx-input font-mono text-xs"
                    rows={draft.dimension === 'USER_ID' ? 3 : 1}
                    placeholder={dimension.placeholder}
                    value={draft.text}
                    onChange={(event) => update(draft.key, { text: event.target.value })}
                    aria-invalid={message ? true : undefined}
                    aria-describedby={`${rowId}-hint${message ? ` ${rowId}-error` : ''}`}
                  />
                  <p id={`${rowId}-hint`} className="mt-4 text-xs text-text-subtle">
                    {dimension.hint}
                  </p>
                  {message ? (
                    <p id={`${rowId}-error`} className="mt-4 text-xs text-danger">
                      {message}
                    </p>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ol>
      )}

      <div className="flex flex-wrap gap-8">
        <button
          type="button"
          className="nx-btn-secondary"
          disabled={drafts.length >= 50}
          onClick={() => add({ dimension: 'PLATFORM', operator: 'IN', values: [], result: true })}
        >
          Add rule
        </button>
        <button
          type="button"
          className="nx-btn-secondary"
          disabled={drafts.length >= 49}
          onClick={() => {
            // A version range is two deny rules in front of the percentage: below the minimum is off, at or
            // above the maximum is off, and everything between falls through to the rollout.
            add({ dimension: 'APP_VERSION', operator: 'LT', values: [], result: false });
            add({ dimension: 'APP_VERSION', operator: 'GTE', values: [], result: false });
          }}
        >
          Add app-version range
        </button>
      </div>

      <div>
        <label htmlFor={`${baseId}-note`} className="nx-label">
          Audit note (at least {JUSTIFICATION_MIN} characters)
        </label>
        <textarea
          id={`${baseId}-note`}
          className="nx-input"
          rows={2}
          maxLength={REASON_MAX}
          value={note}
          onChange={(event) => setNote(event.target.value)}
        />
        <p className="mt-4 text-xs text-text-subtle">
          Recorded on the audit row with the rules before and after, and your handle.
        </p>
      </div>

      <ConfirmButton
        label="Save targeting rules"
        tone="primary"
        title={`Replace the targeting rules on ${flag.key}?`}
        confirmLabel="Save and publish"
        pendingLabel="Publishing…"
        disabled={blocked || busy || !changed || !valid || !noteReady}
        onConfirm={apply}
      >
        <p>
          {saved.length} rule(s) become {rules.length}, using the server’s existing publication
          path. In order:
        </p>
        {rules.length === 0 ? (
          <p>No rules: the rollout percentage decides for everybody.</p>
        ) : (
          <ol className="list-decimal space-y-2 pl-16 text-xs">
            {rules.map((rule, index) => (
              <li key={index}>{describeRule(rule)}</li>
            ))}
            <li>Otherwise → the {flag.rolloutPercent}% rollout</li>
          </ol>
        )}
        <p className="whitespace-pre-wrap rounded-md bg-surface-sunken p-8 text-xs">
          {note.trim()}
        </p>
      </ConfirmButton>
    </div>
  );
}
