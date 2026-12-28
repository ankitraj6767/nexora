'use client';

import { useState } from 'react';
import type { ScheduledMutationReceipt } from './scheduled-receipt';
import { ScheduledPostControls } from './ScheduledPostControls';
import { ScheduledCaptionEditor } from './ScheduledCaptionEditor';

const AUDIENCE_LABEL: Record<string, string> = {
  PUBLIC: 'Public',
  FOLLOWERS: 'Followers',
  FRIENDS: 'Friends',
  CLOSE_FRIENDS: 'Close friends',
  PRIVATE: 'Only me',
  CUSTOM: 'Custom',
};

const formatter = new Intl.DateTimeFormat('en', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'UTC',
});

/** Retains the acknowledged state locally until the creator explicitly refreshes the queue. */
export function ScheduledPostCard({
  ownerId,
  postId,
  body,
  audience,
  scheduledFor,
  privacyLabel,
  mediaLabel,
  placeLabel,
}: {
  ownerId: string;
  postId: string;
  body: string;
  audience: string;
  scheduledFor?: string;
  privacyLabel: string;
  mediaLabel: string;
  placeLabel?: string;
}) {
  const [caption, setCaption] = useState(body);
  const [editing, setEditing] = useState(false);
  const [receipt, setReceipt] = useState<ScheduledMutationReceipt | null>(null);
  const published = receipt?.state === 'PUBLISHED';
  const currentTime = receipt?.state === 'SCHEDULED' ? receipt.scheduledFor : scheduledFor;
  const currentAudience = receipt?.audience ?? audience;

  return (
    <li className="nx-card p-16">
      <div className="mb-8 flex flex-wrap items-center gap-8 text-xs text-text-subtle">
        <span className={published ? 'nx-pill-success' : 'nx-pill-warning'}>
          {published ? 'Published' : 'Scheduled'}
        </span>
        {!published && currentTime ? (
          <time dateTime={currentTime}>{formatter.format(new Date(currentTime))} UTC</time>
        ) : null}
        <span aria-hidden>·</span>
        <span>{AUDIENCE_LABEL[currentAudience] ?? currentAudience}</span>
      </div>
      <p className="mb-12 whitespace-pre-wrap break-words text-base text-text">
        {caption || <span className="text-text-subtle">(no caption)</span>}
      </p>
      <div className="mb-12 space-y-4 text-sm text-text-muted">
        <p className="text-xs text-text-subtle">At last queue read</p>
        <p>{privacyLabel}</p>
        <p>{mediaLabel}</p>
        {placeLabel ? <p className="break-words">{placeLabel}</p> : null}
      </div>
      {editing && !published ? (
        <ScheduledCaptionEditor
          ownerId={ownerId}
          postId={postId}
          onSaved={setCaption}
          onClose={() => setEditing(false)}
        />
      ) : currentTime ? (
        <ScheduledPostControls
          ownerId={ownerId}
          postId={postId}
          scheduledFor={currentTime}
          onReceipt={setReceipt}
          onEditCaption={() => setEditing(true)}
        />
      ) : null}
    </li>
  );
}
