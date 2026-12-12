'use client';

import { createContext, useContext, useState } from 'react';
import type { ReactNode } from 'react';
import type { PostView } from '@/lib/types';
import { postContextLine } from '@/lib/feelings';
import { absoluteTime, relativeTime } from '@/lib/format';
import { useT } from '@/i18n/client';
import { PostBody } from '@/app/(app)/PostBody';

import { postEditFields, type EditFields } from './post-edit-fields';

type Projection = {
  postId: string;
  fields: EditFields;
};

function fingerprint(fields: EditFields): string {
  return JSON.stringify([
    fields.body,
    fields.editedAt,
    fields.feeling,
    fields.locationName,
    fields.entities.map((entity) => [
      entity.kind,
      entity.start,
      entity.end,
      entity.hashtag,
      entity.url,
      entity.resolved,
    ]),
  ]);
}

// Jackson Instant values are UTC and can carry sub-millisecond precision. Only use ordered,
// valid revisions; a missing or ambiguous receipt leaves the server-rendered route in charge.
function instant(value: string | undefined): [number, number] | null {
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z$/.exec(value ?? '');
  if (!match) return null;
  const seconds = Date.parse(`${match[1]}Z`);
  if (!Number.isFinite(seconds) || new Date(seconds).toISOString().slice(0, 19) !== match[1]) {
    return null;
  }
  return [seconds, Number((match[2] ?? '').padEnd(9, '0'))];
}

function isNewRevision(fields: EditFields, previous: EditFields): boolean {
  const next = instant(fields.editedAt);
  if (!next) return false;
  if (previous.editedAt === undefined) return true;
  const prior = instant(previous.editedAt);
  return Boolean(prior && (next[0] > prior[0] || (next[0] === prior[0] && next[1] > prior[1])));
}

type VisibleReceipt = {
  receipt: EditFields | null;
  accept(post: PostView | undefined): void;
};

const EditContext = createContext<VisibleReceipt | null>(null);

/**
 * Only the authenticated author can mount this boundary. A confirmed edit may amend the
 * still-visible route snapshot, but a different authorized server snapshot supersedes it.
 */
export function PostEditProjection({
  server,
  children,
}: {
  server: Projection;
  children: ReactNode;
}) {
  const source = JSON.stringify([server.postId, fingerprint(server.fields)]);
  const [state, setState] = useState<{
    source: string;
    generation: number;
    receipt: EditFields | null;
  }>({
    source,
    generation: 0,
    receipt: null,
  });
  const receipt = state.source === source ? state.receipt : null;
  if (state.source !== source) {
    // An acknowledged or competing server revision permanently retires the former local overlay.
    setState({ source, generation: state.generation + 1, receipt: null });
  }

  function accept(post: PostView | undefined) {
    if (post?.id !== server.postId || post.isOwn !== true || !Array.isArray(post.entities)) return;
    const updated = postEditFields(post);
    const submitted = receipt ?? server.fields;
    if (!isNewRevision(updated, submitted)) return;
    setState((current) => {
      if (
        current.source !== source ||
        current.generation !== state.generation ||
        current.receipt !== receipt
      ) {
        return current;
      }
      return { ...current, receipt: updated };
    });
  }

  return <EditContext.Provider value={{ receipt, accept }}>{children}</EditContext.Provider>;
}

export function usePostEditProjection() {
  return useContext(EditContext);
}

export function PostEditContent({
  part,
  children,
}: {
  part: 'body' | 'context' | 'edited';
  children: ReactNode;
}) {
  const t = useT();
  const receipt = usePostEditProjection()?.receipt;
  if (!receipt) return children;
  if (part === 'body') {
    const body = receipt.body ?? '';
    // An existing automatic translation describes the previous route snapshot, not this receipt.
    // Do not start any provider request; the fresh server view restores its usual controls.
    return body.trim() ? <PostBody body={body} entities={receipt.entities} /> : null;
  }
  if (part === 'context') {
    const line = postContextLine(t, receipt);
    return line ? <p className="mt-8 text-xs text-text-muted">{line}</p> : null;
  }
  return receipt.editedAt ? (
    <>
      <span aria-hidden="true">·</span>
      <span title={t('post.editedAt', { time: absoluteTime(receipt.editedAt) })}>
        {t('post.edited')} {relativeTime(receipt.editedAt)}
      </span>
    </>
  ) : null;
}
