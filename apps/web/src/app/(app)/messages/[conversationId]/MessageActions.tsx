'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useT } from '@/i18n/client';
import { editMessage, hideMessage, unsendMessage } from '../messaging-actions';
import { ForwardDialog } from './ForwardDialog';

/**
 * Per-message controls: edit, unsend, forward, hide.
 *
 * Forward opens a conversation picker (`ForwardDialog`) and is offered on every message the viewer can read,
 * their own or not — the server re-checks each target as an ordinary send.
 *
 * <h2>Who gets what</h2>
 * Edit and unsend are the sender's own, because the server allows them only to the sender — asking for
 * either on somebody else's message returns `404`, not `403`, so offering the control to the wrong
 * person would produce a "message not found" error on a message plainly visible on screen.
 *
 * Hide is offered to everybody, on every message including the viewer's own, and that is correct rather
 * than lax: "delete for me" on a message you did not send is the normal case for it, and it only ever
 * affects the caller's own copy.
 *
 * Group admins get no extra power here. `canModerate` is accepted and used only to label the menu
 * honestly — a group admin can remove members, not edit or delete what they said. Wiring admin removal
 * of other people's messages would need a server endpoint that does not exist, and a button that
 * produced a 404 would be worse than its absence.
 *
 * <h2>Unsend is confirmed; hide is not</h2>
 * Unsend destroys the body for everybody and cannot be undone, so it asks. Hide affects one copy and
 * the message can be seen again by reloading history, so asking would be friction for nothing.
 */
export function MessageActions({
  conversationId,
  messageId,
  isOwn,
  body,
  canModerate,
}: {
  conversationId: string;
  messageId: string;
  isOwn: boolean;
  body: string;
  canModerate: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(body);
  const [confirmingUnsend, setConfirmingUnsend] = useState(false);
  const [forwarding, setForwarding] = useState(false);
  const t = useT();
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const router = useRouter();

  function run(action: () => Promise<{ ok: boolean; error?: string }>) {
    setError(null);
    startTransition(async () => {
      const result = await action();
      if (result.ok) {
        setOpen(false);
        setEditing(false);
        setConfirmingUnsend(false);
        router.refresh();
      } else {
        setError(result.error ?? t('messages.actionFailed'));
      }
    });
  }

  if (editing) {
    return (
      <form
        onSubmit={(event) => {
          event.preventDefault();
          run(() => editMessage(conversationId, messageId, draft));
        }}
        className="mt-4 w-full space-y-4"
      >
        <label htmlFor={`edit-${messageId}`} className="sr-only">
          {t('messages.editMessage')}
        </label>
        <textarea
          id={`edit-${messageId}`}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          rows={2}
          maxLength={4000}
          className="nx-input resize-none text-sm"
        />
        <p className="text-2xs text-text-subtle">{t('messages.editHint')}</p>
        <div className="flex items-center gap-4">
          <button type="submit" disabled={isPending} className="nx-btn-primary px-12 text-xs">
            {isPending ? t('common.saving') : t('common.save')}
          </button>
          <button
            type="button"
            onClick={() => {
              setEditing(false);
              setDraft(body);
              setError(null);
            }}
            disabled={isPending}
            className="nx-btn-ghost px-12 text-xs"
          >
            {t('common.cancel')}
          </button>
        </div>
        {error ? (
          <p role="alert" className="text-xs text-danger">
            {error}
          </p>
        ) : null}
      </form>
    );
  }

  if (confirmingUnsend) {
    return (
      <div className="mt-4 w-full space-y-4 rounded-md border border-danger p-8">
        <p className="text-xs text-text">{t('messages.unsendConfirm')}</p>
        <div className="flex items-center gap-4">
          <button
            type="button"
            onClick={() => run(() => unsendMessage(conversationId, messageId))}
            disabled={isPending}
            className="nx-btn-danger px-12 text-xs"
          >
            {isPending ? t('messages.unsending') : t('messages.unsend')}
          </button>
          <button
            type="button"
            onClick={() => {
              setConfirmingUnsend(false);
              setError(null);
            }}
            disabled={isPending}
            className="nx-btn-ghost px-12 text-xs"
          >
            {t('messages.keepIt')}
          </button>
        </div>
        {error ? (
          <p role="alert" className="text-xs text-danger">
            {error}
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <>
      {/*
        Revealed on hover and on focus. `focus-within` is the important half: a hover-only control is
        unreachable by keyboard, and this menu is the only route to editing or unsending a message.

        `opacity` rather than conditional rendering, so the button stays in the tab order at all times.
        A control that enters the DOM on hover cannot be tabbed to at all, because there is no hover
        during keyboard navigation.
      */}
      <button
        type="button"
        onClick={() => setOpen((previous) => !previous)}
        aria-expanded={open}
        aria-label={t('messages.messageOptions')}
        className="nx-focusable rounded-sm px-4 text-2xs text-text-subtle opacity-0 transition-opacity duration-fast hover:text-text focus-visible:opacity-100 group-hover:opacity-100"
      >
        <span aria-hidden="true">···</span>
      </button>

      {open ? (
        <div
          role="group"
          aria-label={
            canModerate ? t('messages.messageOptionsAdmin') : t('messages.messageOptions')
          }
          className="flex items-center gap-4"
        >
          {isOwn ? (
            <>
              <button
                type="button"
                onClick={() => setEditing(true)}
                className="nx-focusable rounded-sm px-4 text-2xs text-text-muted hover:text-text"
              >
                {t('messages.edit')}
              </button>
              <button
                type="button"
                onClick={() => setConfirmingUnsend(true)}
                className="nx-focusable rounded-sm px-4 text-2xs text-danger hover:underline"
              >
                {t('messages.unsend')}
              </button>
            </>
          ) : null}

          <button
            type="button"
            onClick={() => setForwarding(true)}
            className="nx-focusable rounded-sm px-4 text-2xs text-text-muted hover:text-text"
          >
            {t('messages.forward')}
          </button>

          <button
            type="button"
            onClick={() => run(() => hideMessage(conversationId, messageId))}
            disabled={isPending}
            className="nx-focusable rounded-sm px-4 text-2xs text-text-muted hover:text-text"
          >
            {isPending ? t('messages.hiding') : t('messages.hideForMe')}
          </button>

          {error ? (
            <p role="alert" className="text-2xs text-danger">
              {error}
            </p>
          ) : null}
        </div>
      ) : null}

      <ForwardDialog
        open={forwarding}
        onClose={() => {
          setForwarding(false);
          setOpen(false);
        }}
        conversationId={conversationId}
        messageId={messageId}
      />
    </>
  );
}
