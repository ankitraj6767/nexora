'use client';

import { useEffect, useId, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useT } from '@/i18n/client';
import { Dialog } from '@/app/_ui/Dialog';
import { shareTargets, type ShareTarget } from '@/app/_post/post-actions';
import { forwardMessage } from '../messaging-actions';

/** The server's per-request ceiling on forward targets (`ForwardRequest.conversationIds`, max 5). */
const MAX_TARGETS = 5;

/**
 * Forwarding a message into other conversations.
 *
 * The picker lists the viewer's newest conversations, minus incoming requests (replying into a stranger's request
 * would accept it implicitly — that decision belongs to the requests screen) and minus this conversation. Up to
 * five can be chosen, the server's limit; past it the remaining boxes disable and say why.
 *
 * The result is reported per conversation because the server decides per conversation: one target can refuse
 * (a block, a left group) while the others succeed. "Sent" never distinguishes a delivered copy from one that
 * landed in a message request — the sender is not told that, by design.
 */
export function ForwardDialog({
  open,
  onClose,
  conversationId,
  messageId,
}: {
  open: boolean;
  onClose: () => void;
  conversationId: string;
  messageId: string;
}) {
  const t = useT();
  const id = useId();
  const router = useRouter();
  const [targets, setTargets] = useState<ShareTarget[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [chosen, setChosen] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [outcomes, setOutcomes] = useState<{ title: string; sent: boolean }[] | null>(null);
  const [isPending, startTransition] = useTransition();

  useEffect(() => {
    if (!open || targets !== null) {
      return;
    }
    let cancelled = false;
    void shareTargets().then(
      (result) => {
        if (cancelled) return;
        if (result.ok) {
          setTargets((result.targets ?? []).filter((target) => target.id !== conversationId));
        } else {
          setLoadError(result.error ?? t('messages.forwardLoadError'));
        }
      },
      () => {
        if (!cancelled) setLoadError(t('messages.forwardLoadError'));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [open, targets, conversationId, t, loadAttempt]);

  function close() {
    setLoadError(null);
    setChosen([]);
    setError(null);
    setOutcomes(null);
    onClose();
  }

  function submit() {
    if (chosen.length === 0 || isPending) {
      return;
    }
    setError(null);
    startTransition(async () => {
      const result = await forwardMessage(conversationId, messageId, chosen);
      if (!result.ok) {
        setError(result.error ?? t('messages.forwardFailed'));
        return;
      }
      const titles = new Map((targets ?? []).map((target) => [target.id, target.title]));
      setOutcomes(
        (result.outcomes ?? []).map((outcome) => ({
          title: titles.get(outcome.conversationId) ?? t('common.someone'),
          sent: outcome.sent,
        })),
      );
      setChosen([]);
      router.refresh();
    });
  }

  const full = chosen.length >= MAX_TARGETS;

  return (
    <Dialog
      open={open}
      onClose={close}
      title={t('messages.forwardTitle')}
      description={t('messages.forwardLead', { max: MAX_TARGETS })}
    >
      {outcomes ? (
        <div className="space-y-12">
          <ul aria-live="polite" className="space-y-4 text-sm">
            {outcomes.map((outcome, index) => (
              <li
                key={`${outcome.title}-${index}`}
                className={outcome.sent ? 'text-text' : 'text-danger'}
              >
                {outcome.sent
                  ? t('messages.forwardSent', { name: outcome.title })
                  : t('messages.forwardRefused', { name: outcome.title })}
              </li>
            ))}
          </ul>
          <div className="flex justify-end">
            <button type="button" onClick={close} className="nx-btn-primary px-16">
              {t('common.done')}
            </button>
          </div>
        </div>
      ) : loadError ? (
        <div role="alert" className="space-y-8 text-center">
          <p className="text-sm text-danger">{loadError}</p>
          <button
            type="button"
            className="nx-btn-secondary"
            onClick={() => {
              setLoadError(null);
              setLoadAttempt((attempt) => attempt + 1);
            }}
          >
            {t('common.retry')}
          </button>
        </div>
      ) : targets === null ? (
        <p aria-busy="true" className="text-sm text-text-muted">
          {t('common.loading')}
        </p>
      ) : targets.length === 0 ? (
        <p className="text-sm text-text-muted">{t('messages.forwardEmpty')}</p>
      ) : (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
          className="space-y-12"
        >
          <fieldset>
            <legend className="sr-only">{t('messages.forwardTo')}</legend>
            <p id={`${id}-count`} className="mb-8 text-xs text-text-muted" aria-live="polite">
              {t('messages.forwardCount', { count: chosen.length, max: MAX_TARGETS })}
            </p>
            <ul className="divide-y divide-border rounded-md border border-border">
              {targets.map((target) => {
                const checked = chosen.includes(target.id);
                const inputId = `${id}-${target.id}`;
                return (
                  <li key={target.id}>
                    <label
                      htmlFor={inputId}
                      className="flex min-h-tap cursor-pointer items-center gap-8 px-12 text-sm text-text hover:bg-surface-hover"
                    >
                      <input
                        id={inputId}
                        type="checkbox"
                        checked={checked}
                        disabled={!checked && full}
                        aria-describedby={`${id}-count`}
                        onChange={(event) =>
                          setChosen((current) =>
                            event.target.checked
                              ? [...current, target.id].slice(0, MAX_TARGETS)
                              : current.filter((candidate) => candidate !== target.id),
                          )
                        }
                        className="nx-focusable size-16 accent-accent"
                      />
                      <span className="min-w-0 truncate">{target.title}</span>
                    </label>
                  </li>
                );
              })}
            </ul>
          </fieldset>
          {error ? (
            <p role="alert" className="text-sm text-danger">
              {error}
            </p>
          ) : null}
          <div className="flex justify-end gap-8">
            <button type="button" onClick={close} className="nx-btn-ghost px-12">
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              disabled={chosen.length === 0 || isPending}
              className="nx-btn-primary px-16"
            >
              <span aria-live="polite">
                {isPending ? t('common.sending') : t('messages.forward')}
              </span>
            </button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
