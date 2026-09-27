'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { leaveConversation, setMuted, setNotificationLevel } from '../../messaging-actions';
import { absoluteTime } from '@/lib/format';

/**
 * Per-member settings: mute, notification level, leave.
 *
 * <h2>These are yours alone</h2>
 * Every control here is scoped to the caller's own participant row. Muting does not mute the
 * conversation for anybody else, and nobody else can tell that you have. Worth saying in the UI, because
 * "mute" in some products means "silence this for everyone" and getting that wrong would be a socially
 * expensive mistake.
 *
 * <h2>Leaving is worded differently for a group you administer</h2>
 * When the last admin leaves a group, the server promotes the longest-standing remaining member — because
 * a group with no admin cannot add anybody, be renamed, or remove a bad actor. That is a real consequence
 * of the button and it is stated rather than left as a surprise.
 *
 * On a direct conversation, leaving means "remove this from my inbox" rather than anything about the other
 * person, so the copy says that instead.
 */
export function ConversationSettings({
  conversationId,
  muted,
  mutedUntil,
  notificationLevel,
  isGroup,
  isAdmin,
  otherCount,
}: {
  conversationId: string;
  muted: boolean;
  mutedUntil?: string;
  notificationLevel: 'ALL' | 'MENTIONS' | 'NONE';
  isGroup: boolean;
  isAdmin: boolean;
  /** Used only to word the "last admin" warning honestly. */
  otherCount: number;
}) {
  const [confirmingLeave, setConfirmingLeave] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const router = useRouter();

  function run(action: () => Promise<{ ok: boolean; error?: string }>) {
    setError(null);
    startTransition(async () => {
      const result = await action();
      if (result.ok) {
        router.refresh();
      } else {
        setError(result.error ?? 'That did not work.');
      }
    });
  }

  return (
    <section aria-labelledby="settings-heading" className="space-y-16">
      <h2 id="settings-heading" className="text-base font-semibold text-text">
        Your settings
      </h2>

      <div className="nx-card divide-y divide-border">
        {/* ----------------------------------------------------------- mute */}
        <div className="flex items-center gap-12 p-16">
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium text-text">Mute</p>
            <p className="mt-2 text-xs text-text-muted">
              Stops notifications for you only. Nobody else can tell.
              {muted && mutedUntil ? (
                <>
                  {' '}
                  Muted until{' '}
                  <time dateTime={mutedUntil} title={absoluteTime(mutedUntil)}>
                    {absoluteTime(mutedUntil)}
                  </time>
                  .
                </>
              ) : null}
            </p>
          </div>
          {/*
            A button with aria-pressed rather than a checkbox. The action is a request that can fail, and a
            checkbox that visually toggles before the server agrees would misreport the state. aria-pressed
            gives a screen reader the on/off state without pretending to be a form control.
          */}
          <button
            type="button"
            aria-pressed={muted}
            onClick={() => run(() => setMuted(conversationId, !muted))}
            disabled={isPending}
            className={muted ? 'nx-btn-primary shrink-0' : 'nx-btn-secondary shrink-0'}
          >
            {isPending ? 'Saving…' : muted ? 'Muted' : 'Mute'}
          </button>
        </div>

        {/* ----------------------------------------------------------- notification level */}
        <div className="space-y-8 p-16">
          <div>
            <p className="text-sm font-medium text-text">Notify me about</p>
            <p className="mt-2 text-xs text-text-muted">
              {isGroup
                ? 'Choose how much this group interrupts you.'
                : 'Choose how much this conversation interrupts you.'}
            </p>
          </div>

          {/*
            A radiogroup, because these are mutually exclusive options and that is what the role conveys —
            arrow-key navigation between them comes free, and a screen reader announces "2 of 3".
          */}
          <div role="radiogroup" aria-label="Notification level" className="flex flex-wrap gap-8">
            {(
              [
                { value: 'ALL', label: 'Everything', hint: 'Every message' },
                { value: 'MENTIONS', label: 'Mentions', hint: 'Only when named' },
                { value: 'NONE', label: 'Nothing', hint: 'No notifications' },
              ] as const
            ).map((option) => {
              const isActive = notificationLevel === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  role="radio"
                  aria-checked={isActive}
                  onClick={() => {
                    if (!isActive) {
                      run(() => setNotificationLevel(conversationId, option.value));
                    }
                  }}
                  disabled={isPending}
                  className={`nx-focusable flex min-h-tap flex-col items-start rounded-md border px-12 py-8 text-start transition-colors duration-fast ${
                    isActive
                      ? 'border-accent bg-accent-subtle'
                      : 'border-border bg-surface hover:bg-surface-hover'
                  }`}
                >
                  <span className="text-sm font-medium text-text">{option.label}</span>
                  <span className="text-2xs text-text-muted">{option.hint}</span>
                </button>
              );
            })}
          </div>

          {/*
            Honest about an interaction that is easy to misread. MENTIONS is not implemented as a separate
            delivery path in this client, and the server's notification pipeline decides what a level means
            — so rather than describe behaviour this UI cannot verify, it says where the authority is.
          */}
          {notificationLevel === 'MENTIONS' ? (
            <p className="text-2xs text-text-subtle">
              Mentions only applies where a message names you directly.
            </p>
          ) : null}
        </div>

        {/* ----------------------------------------------------------- leave */}
        <div className="space-y-8 p-16">
          {confirmingLeave ? (
            <div className="space-y-8 rounded-md border border-danger p-12">
              <p className="text-sm text-text">
                {isGroup ? 'Leave this group?' : 'Remove this conversation from your inbox?'}
              </p>
              <p className="text-xs text-text-muted">
                {isGroup ? (
                  <>
                    You will stop receiving messages and lose access to the history. If you are
                    added back later, you will not see what was said while you were gone.
                    {isAdmin && otherCount > 0 ? (
                      <>
                        {' '}
                        You are an admin — if you are the last one, the longest-standing remaining
                        member becomes admin automatically.
                      </>
                    ) : null}
                  </>
                ) : (
                  <>
                    This removes the conversation from your inbox. It does not block or notify the
                    other person, and a new message from them can start it again.
                  </>
                )}
              </p>
              <div className="flex items-center gap-8">
                <button
                  type="button"
                  onClick={() => run(() => leaveConversation(conversationId))}
                  disabled={isPending}
                  className="nx-btn-danger px-12 text-xs"
                >
                  {isPending ? 'Leaving…' : isGroup ? 'Leave group' : 'Remove'}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmingLeave(false)}
                  disabled={isPending}
                  className="nx-btn-ghost px-12 text-xs"
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmingLeave(true)}
              className="nx-focusable rounded-md text-sm font-medium text-danger hover:underline"
            >
              {isGroup ? 'Leave group' : 'Remove from inbox'}
            </button>
          )}
        </div>
      </div>

      {error ? (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}
    </section>
  );
}
