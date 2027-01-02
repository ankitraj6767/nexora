'use client';

import { useRef, useState } from 'react';
import { addRule, editRule, reviewRules, type RuleOutcome } from './rule-actions';
import {
  matchesDraft,
  normalizedRuleDraft,
  ruleChanges,
  RULE_LIMIT,
  RULE_TITLE_MAX,
  RULE_DESCRIPTION_MAX,
  type RuleScope,
  type RuleRow,
  type RuleDraft,
} from './rule-receipt';
const empty: RuleDraft = { title: '', description: '' };
type Review = Extract<RuleOutcome, { status: 'review' }>;
export function RuleEditor({ scope, initialRules }: { scope: RuleScope; initialRules: RuleRow[] }) {
  const [rules, setRules] = useState(initialRules);
  const [target, setTarget] = useState<string | null>(null);
  const [draft, setDraft] = useState<RuleDraft>(empty);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [review, setReview] = useState<Review | null>(null);
  const [reviewed, setReviewed] = useState(false);
  const [pending, setPending] = useState(false);
  const gate = useRef(false);
  const disabled = pending || Boolean(review);
  function choose(rule: RuleRow | null) {
    setTarget(rule?.id ?? null);
    setDraft(rule ? { title: rule.title, description: rule.description } : empty);
    setReview(null);
    setReviewed(false);
    setError(null);
    setNotice(null);
  }
  function accept(result: Extract<RuleOutcome, { status: 'saved' }>) {
    setRules(result.rules);
    choose(result.rule);
    setNotice('Rule details confirmed.');
  }
  async function save() {
    if (gate.current || review) return;
    gate.current = true;
    setPending(true);
    setError(null);
    setNotice(null);
    try {
      const result =
        target === null
          ? await addRule(scope, rules, draft)
          : await editRule(scope, rules, target, draft);
      if (result.status === 'saved') accept(result);
      else if (result.status === 'rejected') setError(result.message);
      else {
        setReview(result);
        setReviewed(false);
        setError(result.message);
      }
    } catch {
      const result: Review = {
        status: 'review',
        outcome: 'unknown',
        message:
          'The rule change could not be confirmed. Review current rules before trying again.',
      };
      setReview(result);
      setReviewed(false);
      setError(result.message);
    } finally {
      gate.current = false;
      setPending(false);
    }
  }
  async function reconcile() {
    if (gate.current || !review) return;
    gate.current = true;
    setPending(true);
    setNotice(null);
    setReviewed(false);
    try {
      const result = await reviewRules(scope);
      if (result.status !== 'ready') {
        setError(
          'The current rules or your management role could not be confirmed. Your draft is retained.',
        );
        return;
      }
      setReviewed(true);
      if (target === null) {
        setRules(result.value);
        if (review.outcome === 'unknown') {
          // A matching rule's text is never proof that an ambiguous add was ours.
          setError(
            'Current rules loaded. The addition is still unconfirmed, even if matching text appears. Review the list; discard this draft before starting another rule.',
          );
        } else {
          setReview(null);
          setError(
            'Current rules loaded. No addition was attempted; review your retained draft before saving.',
          );
        }
        return;
      }
      const previous = rules.find((rule) => rule.id === target);
      const current = result.value.find((rule) => rule.id === target);
      const requested = normalizedRuleDraft(draft);
      setRules(result.value);
      if (!previous || current?.number !== previous.number || !requested) {
        setError(
          'The selected rule could not be confirmed. Your draft is retained; discard it only after reviewing the current rules.',
        );
        return;
      }
      if (matchesDraft(current, requested)) {
        choose(current);
        setNotice('The current rule matches your draft.');
        return;
      }
      const changes = ruleChanges(previous, requested);
      setDraft({
        title: changes.title ?? current.title,
        description: changes.description ?? current.description,
      });
      setReview(null);
      setError(
        'Current rule details differ. Your draft edits are retained; review them before saving again.',
      );
    } catch {
      setError('The current rules could not be checked. Your draft is retained.');
    } finally {
      gate.current = false;
      setPending(false);
    }
  }
  return (
    <>
      {rules.length === 0 ? (
        <p className="nx-card p-16 text-sm text-text-muted">No community rules were returned.</p>
      ) : (
        <ul className="nx-card divide-y divide-border">
          {rules.map((rule) => (
            <li key={rule.id} className="space-y-8 p-16">
              <p className="text-xs font-semibold text-text-muted">Rule {rule.number}</p>
              <h3 className="whitespace-pre-wrap break-words font-medium">{rule.title}</h3>
              {rule.description ? (
                <p className="whitespace-pre-wrap break-words text-sm text-text-muted">
                  {rule.description}
                </p>
              ) : null}
              <button
                type="button"
                className="nx-btn-secondary"
                disabled={disabled}
                onClick={() => choose(rule)}
              >
                Edit rule {rule.number}
              </button>
            </li>
          ))}
        </ul>
      )}
      <form
        className="nx-card mt-12 space-y-12 p-16"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <h3 className="font-semibold">{target === null ? 'Add a rule' : 'Edit selected rule'}</h3>
        <p className="text-xs text-text-muted">
          Rule numbers are assigned by the server and are not renumbered. Current rules are checked
          before saving, but another moderator may still make a change concurrently.
        </p>
        {error ? (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        ) : null}
        {notice ? (
          <p role="status" className="text-sm text-success">
            {notice}
          </p>
        ) : null}
        <label className="nx-label" htmlFor="rule-title">
          Rule title
        </label>
        <input
          id="rule-title"
          name="title"
          className="nx-input"
          value={draft.title}
          disabled={disabled}
          onChange={(event) => {
            setDraft({ ...draft, title: event.target.value });
            setError(null);
            setNotice(null);
          }}
        />
        <p className="text-xs text-text-muted">Required, up to {RULE_TITLE_MAX} characters.</p>
        <label className="nx-label" htmlFor="rule-description">
          Rule description
        </label>
        <textarea
          id="rule-description"
          name="description"
          className="nx-input"
          rows={4}
          value={draft.description}
          disabled={disabled}
          onChange={(event) => {
            setDraft({ ...draft, description: event.target.value });
            setError(null);
            setNotice(null);
          }}
        />
        <p className="text-xs text-text-muted">
          Optional, up to {RULE_DESCRIPTION_MAX} characters. Leave blank to clear.
        </p>
        {target === null && rules.length >= RULE_LIMIT ? (
          <p className="text-sm text-text-muted">This community already has 20 rules.</p>
        ) : null}
        <div className="flex flex-wrap gap-8">
          {review ? (
            <>
              <button
                type="button"
                className="nx-btn-secondary"
                disabled={pending}
                onClick={reconcile}
              >
                Review current rules
              </button>
              {reviewed ? (
                <button
                  type="button"
                  className="nx-btn-secondary"
                  disabled={pending}
                  onClick={() => choose(null)}
                >
                  Discard draft and start a new rule
                </button>
              ) : null}
            </>
          ) : (
            <>
              <button
                type="submit"
                className="nx-btn-primary"
                disabled={pending || (target === null && rules.length >= RULE_LIMIT)}
              >
                {pending ? 'Saving…' : target === null ? 'Add rule' : 'Save rule'}
              </button>
              {target !== null ? (
                <button
                  type="button"
                  className="nx-btn-secondary"
                  disabled={pending}
                  onClick={() => choose(null)}
                >
                  Start a new rule
                </button>
              ) : null}
            </>
          )}
        </div>
      </form>
    </>
  );
}
