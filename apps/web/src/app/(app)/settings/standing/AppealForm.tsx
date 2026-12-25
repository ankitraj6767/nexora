'use client';

import { useRef, useState, useTransition } from 'react';
import { verifyCurrentStepUpScope } from '../security/step-up-actions';
import { absoluteTime } from '@/lib/format';
import { useT } from '@/i18n/client';
import type { MessageKey } from '@/i18n/translate';
import { fileAppeal } from './appeal-actions';

const REASONS = [
  { value: '', label: 'standing.reason.none' },
  { value: 'MISTAKE', label: 'standing.reason.MISTAKE' },
  { value: 'CONTEXT', label: 'standing.reason.CONTEXT' },
  { value: 'TOO_SEVERE', label: 'standing.reason.TOO_SEVERE' },
  { value: 'ACCOUNT_COMPROMISED', label: 'standing.reason.ACCOUNT_COMPROMISED' },
  { value: 'OTHER', label: 'standing.reason.OTHER' },
] as const satisfies readonly { value: string; label: MessageKey }[];

/**
 * Appeal one decision. Not optimistic: an appeal is a request to a person, and "sent" must mean the server has
 * it and a review deadline exists.
 */
export function AppealForm({
  userId,
  binding,
  enforcementId,
  decisionId,
}: {
  userId: string;
  binding: string;
  enforcementId: string;
  decisionId: string;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [statement, setStatement] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const sending = useRef(false);
  const [retired, setRetired] = useState(false);
  const retiredRef = useRef(false);
  const retire = () => {
    retiredRef.current = true;
    setRetired(true);
    setError(t('standing.sendUnconfirmed'));
  };
  const reviewLink = (
    <a href="/settings/standing" className="nx-btn-secondary">
      {t('standing.reviewStanding')}
    </a>
  );

  if (sent) {
    return (
      <div className="mt-8 space-y-8">
        <p role="status" className="text-sm text-text">
          {sent}
        </p>
        {reviewLink}
      </div>
    );
  }

  if (!open) {
    return (
      <button type="button" className="nx-btn-secondary mt-8" onClick={() => setOpen(true)}>
        {t('standing.appealButton')}
      </button>
    );
  }

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (sending.current || retiredRef.current) return;
    sending.current = true;
    setError(null);
    startTransition(async () => {
      try {
        const result = await fileAppeal(
          userId,
          binding,
          enforcementId,
          decisionId,
          statement,
          reason || undefined,
        );
        if (!result.ok) {
          if (result.code === 'APPEAL_REVIEW') retire();
          else setError(result.error ?? t('standing.sendFailed'));
          return;
        }
        if (
          !result.appealId ||
          result.decisionId !== decisionId ||
          !result.slaDeadline ||
          !(await verifyCurrentStepUpScope(userId, binding)).ok
        ) {
          retire();
          return;
        }
        setSent(t('standing.sentBy', { date: absoluteTime(result.slaDeadline) }));
        retiredRef.current = true;
      } catch {
        retire();
      } finally {
        sending.current = false;
      }
    });
  };

  return (
    <form onSubmit={submit} className="mt-8 space-y-8" noValidate>
      <div>
        <label htmlFor={`reason-${decisionId}`} className="nx-label">
          {t('accountData.reason')}
        </label>
        <select
          id={`reason-${decisionId}`}
          className="nx-input"
          disabled={pending || retired}
          value={reason}
          onChange={(event) => setReason(event.target.value)}
        >
          {REASONS.map((option) => (
            <option key={option.value} value={option.value}>
              {t(option.label)}
            </option>
          ))}
        </select>
      </div>
      <div>
        <label htmlFor={`statement-${decisionId}`} className="nx-label">
          {t('standing.statement')}{' '}
          <span className="font-normal text-text-muted">{t('accountData.optional')}</span>
        </label>
        <textarea
          id={`statement-${decisionId}`}
          className="nx-input"
          rows={4}
          maxLength={2000}
          disabled={pending || retired}
          value={statement}
          onChange={(event) => setStatement(event.target.value)}
        />
      </div>
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      {retired ? reviewLink : null}
      <div className="flex gap-8">
        <button
          type="button"
          className="nx-btn-ghost"
          disabled={pending || retired}
          onClick={() => setOpen(false)}
        >
          {t('common.cancel')}
        </button>
        <button type="submit" className="nx-btn-primary" disabled={pending || retired}>
          <span aria-live="polite">{pending ? t('common.sending') : t('standing.send')}</span>
        </button>
      </div>
    </form>
  );
}
