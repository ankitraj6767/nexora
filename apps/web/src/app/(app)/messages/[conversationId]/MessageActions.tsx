'use client';

import { useRef, useState, useTransition } from 'react';
import { useT } from '@/i18n/client';
import { editMessage, hideMessage, unsendMessage } from '../messaging-actions';
import { ForwardDialog } from './ForwardDialog';
import type { ReasonOption } from '@/lib/types';
import { ReportDialog } from '@/app/(app)/ReportDialog';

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
 * Both unsend and durable own hide ask for explicit confirmation. Neither can be reversed by a history reload.
 */
export function MessageActions({
  viewerId,
  conversationId,
  messageId,
  isOwn,
  reportOptions = [],
  body,
  canModerate,
}: {
  viewerId: string;
  conversationId: string;
  messageId: string;
  isOwn: boolean;
  reportOptions?: ReasonOption[];
  body: string;
  canModerate: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(body);
  const [confirmingUnsend, setConfirmingUnsend] = useState(false);
  const [confirmingHide, setConfirmingHide] = useState(false);
  const [forwarding, setForwarding] = useState(false);
  const t = useT();
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const lock = useRef(false);
  const [unconfirmed, setUnconfirmed] = useState(false);

  function run(action: () => Promise<{ ok: boolean; error?: string; code?: string }>) {
    if (lock.current || unconfirmed) return;
    lock.current = true;
    setError(null);
    startTransition(async () => {
      try {
        const result = await action();
        if (result.ok) {
          // A confirmed write merits a fresh authorized document, not a competing Flight refresh
          // that can leave a hidden/unsent body visible. Keep the lock until navigation replaces us.
          window.location.reload();
        } else if (
          result.code === 'MESSAGE_WRITE_UNCONFIRMED' ||
          result.code?.startsWith('DRAFT_SCOPE_')
        ) {
          setUnconfirmed(true);
        } else {
          setError(result.error ?? t('messages.actionFailed'));
          lock.current = false;
        }
      } catch {
        setUnconfirmed(true);
      }
    });
  }

  if (unconfirmed) {
    return (
      <div role="alert" className="mt-4 space-y-4 text-xs text-text">
        <p>{t('messages.messageWriteUnconfirmed')}</p>
        <button type="button" className="nx-btn-secondary" onClick={() => window.location.reload()}>
          {t('messages.reviewConversation')}
        </button>
      </div>
    );
  }

  if (editing) {
    return (
      <form
        onSubmit={(event) => {
          event.preventDefault();
          run(() => editMessage(conversationId, messageId, draft, viewerId));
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

  if (confirmingUnsend || confirmingHide) {
    return (
      <div className="mt-4 w-full space-y-4 rounded-md border border-danger p-8">
        <p className="text-xs text-text">
          {t(confirmingHide ? 'messages.hideConfirm' : 'messages.unsendConfirm')}
        </p>
        <div className="flex items-center gap-4">
          <button
            type="button"
            onClick={() =>
              run(() =>
                confirmingHide
                  ? hideMessage(conversationId, messageId, viewerId)
                  : unsendMessage(conversationId, messageId, viewerId),
              )
            }
            disabled={isPending}
            className="nx-btn-danger px-12 text-xs"
          >
            {confirmingHide
              ? isPending
                ? t('messages.hiding')
                : t('messages.hideForMe')
              : isPending
                ? t('messages.unsending')
                : t('messages.unsend')}
          </button>
          <button
            type="button"
            onClick={() => {
              setConfirmingUnsend(false);
              setConfirmingHide(false);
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
        className="nx-focusable rounded-sm px-4 text-2xs text-text-subtle opacity-100 transition-opacity sm:opacity-0 duration-fast hover:text-text focus-visible:opacity-100 group-hover:opacity-100"
      >
        <span aria-hidden="true">···</span>
      </button>

      <div
        role="group"
        hidden={!open}
        aria-label={canModerate ? t('messages.messageOptionsAdmin') : t('messages.messageOptions')}
        className={open ? 'flex flex-wrap items-center gap-4' : 'hidden'}
      >
        {isOwn ? (
          <>
            <button
              type="button"
              onClick={() => {
                setDraft(body);
                setEditing(true);
              }}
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
          onClick={() => setConfirmingHide(true)}
          disabled={isPending}
          className="nx-focusable rounded-sm px-4 text-2xs text-text-muted hover:text-text"
        >
          {isPending ? t('messages.hiding') : t('messages.hideForMe')}
        </button>

        {!isOwn && viewerId ? (
          <ReportDialog
            key={`${viewerId}:${messageId}`}
            targetType="MESSAGE"
            targetId={messageId}
            expectedViewerId={viewerId}
            targetLabel={t('reportHistory.messageTarget')}
            sourceSurface="MESSAGE_THREAD"
            reasons={reportOptions}
            compact
          />
        ) : null}
        {error ? (
          <p role="alert" className="text-2xs text-danger">
            {error}
          </p>
        ) : null}
      </div>

      <ForwardDialog
        open={forwarding}
        viewerId={viewerId}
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
