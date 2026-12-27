'use client';

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { useT } from '@/i18n/client';
import { useReactionViewer } from '@/app/_post/reactions';
import type { MessageView } from '@/lib/types';
import { checkSentMessage, type MessageSendOptions } from '../messaging-actions';
import {
  exactConfirmedText,
  visibleConfirmedTexts,
  type LocalConfirmedText,
} from './confirmed-message-projection';

const MAX_VISIBLE_RECEIPTS = 30;
// A UI receipt is a short-lived bridge, never a permanent second message history.
const MAX_RECEIPT_AGE_MS = 15_000;
type Accept = (
  message: MessageView | undefined,
  body: string,
  options: MessageSendOptions,
  alreadyRead: boolean,
) => boolean;
const Projection = createContext<{
  accept: Accept;
  receipts: LocalConfirmedText[];
  review: boolean;
}>({
  accept: () => false,
  receipts: [],
  review: false,
});

export function useConfirmedMessageProjection() {
  return useContext(Projection);
}

export function ConfirmedMessageProvider({
  viewerId,
  conversationId,
  source,
  sourceIds,
  latestSentAt,
  enabled,
  children,
}: {
  viewerId: string;
  conversationId: string;
  source: string;
  sourceIds: string[];
  latestSentAt?: string;
  enabled: boolean;
  children: ReactNode;
}) {
  const router = useRouter();
  const t = useT();
  const activeViewer = useReactionViewer();
  const initial = useRef({ viewerId, conversationId });
  const retired = useRef(false);
  if (
    activeViewer !== viewerId ||
    initial.current.viewerId !== viewerId ||
    initial.current.conversationId !== conversationId
  )
    retired.current = true;
  const ownerCurrent = activeViewer === viewerId && !retired.current;
  const scope = { viewerId, conversationId, source, sourceIds, enabled, ownerCurrent };
  const live = useRef({ ...scope, latestSentAt });
  live.current = { ...scope, latestSentAt };
  const mounted = useRef(false);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      for (const timer of timers.current) clearTimeout(timer);
      timers.current = [];
    };
  }, []);
  const [entries, setEntries] = useState<LocalConfirmedText[]>([]);
  const [needsReview, setNeedsReview] = useState<string | null>(null);
  const receipts = visibleConfirmedTexts(entries, scope);
  if (receipts.length !== entries.length) setEntries(receipts);
  const review = ownerCurrent && enabled && (receipts.length > 0 || needsReview === source);
  if (needsReview !== null && (needsReview !== source || !ownerCurrent || !enabled))
    setNeedsReview(null);

  function stillAwaiting(id: string, base: string) {
    const current = live.current;
    return (
      mounted.current &&
      current.ownerCurrent &&
      current.enabled &&
      current.source === base &&
      !current.sourceIds.includes(id)
    );
  }
  function retireForReview(id: string, base: string) {
    if (!stillAwaiting(id, base)) return;
    setEntries((previous) => previous.filter(({ receipt }) => receipt.id !== id));
    setNeedsReview(base);
  }

  const accept: Accept = (message, body, options, alreadyRead) => {
    const current = live.current;
    if (
      !mounted.current ||
      !current.ownerCurrent ||
      !current.enabled ||
      options.expectedViewerId !== current.viewerId
    )
      return false;
    const receipt = exactConfirmedText(message, current.conversationId, body, options);
    if (!receipt) return false;
    // A server-rendered row (including a tombstone) is the only representation once present.
    if (current.sourceIds.includes(receipt.id)) return true;
    // Never insert a historical/read-back row out of order into the newest history projection.
    if (current.latestSentAt && Date.parse(receipt.sentAt) < Date.parse(current.latestSentAt))
      return false;
    const base = current.source;
    setEntries((previous) =>
      [
        ...visibleConfirmedTexts(previous, current).filter(
          ({ receipt: entry }) => entry.id !== receipt.id,
        ),
        { receipt, base },
      ].slice(-MAX_VISIBLE_RECEIPTS),
    );
    const timer = setTimeout(() => {
      timers.current = timers.current.filter((item) => item !== timer);
      retireForReview(receipt.id, base);
    }, MAX_RECEIPT_AGE_MS);
    timers.current.push(timer);

    // Independently verify the exact own message against the current authorized history. A missing
    // or denied read retires the displayed text; never manufacture a new send or show a hidden row.
    if (alreadyRead) {
      router.refresh();
    } else {
      void checkSentMessage(receipt.conversationId, receipt.body, options)
        .then((result) => {
          if (!stillAwaiting(receipt.id, base)) return;
          const read = result.ok
            ? exactConfirmedText(result.message, receipt.conversationId, receipt.body, options)
            : null;
          if (read?.id !== receipt.id) {
            retireForReview(receipt.id, base);
            return;
          }
          // This is a new authorized read after the exact receipt, separate from the original Flight.
          router.refresh();
        })
        .catch(() => retireForReview(receipt.id, base));
    }
    return true;
  };

  if (!ownerCurrent)
    return (
      <div role="alert" className="nx-card p-24">
        <p className="text-sm text-text">{t('common.genericError')}</p>
        <Link href="/messages" className="nx-btn-secondary mt-8">
          {t('messages.conversationTitle')}
        </Link>
      </div>
    );
  return <Projection.Provider value={{ accept, receipts, review }}>{children}</Projection.Provider>;
}

/** Server-rendered message rows are still authoritative. Only exact recently confirmed own text
 * may bridge a stale empty/list render, without invented reply, reaction, delivery or other actions.
 */
export function ConfirmedMessageList({
  rows,
  empty,
  reviewHref,
}: {
  rows: ReactNode[];
  empty: ReactNode;
  reviewHref: string;
}) {
  const t = useT();
  const { receipts, review } = useConfirmedMessageProjection();
  return (
    <>
      {rows.length || receipts.length ? (
        <ol className="space-y-8">
          {rows}
          {receipts.map(({ receipt }) => (
            <li key={receipt.id} data-confirmed-message={receipt.id}>
              <div className="flex justify-end">
                <div className="max-w-message rounded-lg bg-accent px-12 py-8 text-text-on-accent">
                  <p className="whitespace-pre-wrap break-words text-sm">{receipt.body}</p>
                </div>
              </div>
              <p
                data-message-send-state="sent"
                title={t('messages.sentStatusHint')}
                className="mt-2 px-12 text-end text-2xs text-text-subtle"
              >
                {t('messages.sentStatus')}
              </p>
            </li>
          ))}
        </ol>
      ) : review ? null : (
        empty
      )}
      {review ? (
        <div
          role="status"
          className="flex flex-wrap items-center justify-end gap-8 text-xs text-text-muted"
        >
          <span>{t('messages.confirmedReadPending')}</span>
          <a href={reviewHref} className="nx-focusable underline">
            {t('messages.reviewConversation')}
          </a>
        </div>
      ) : null}
    </>
  );
}
