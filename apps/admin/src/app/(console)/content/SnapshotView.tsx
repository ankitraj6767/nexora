'use client';

import Link from 'next/link';
import { useState } from 'react';
import { humanise, severityPill, shortId, timestamp } from '@/lib/format';
import type { ContentSnapshot, MediaView } from '@/lib/types';
import { currentGifOriginal } from './gif-original';
import { currentNonGifRenditions, galleryItem } from './media-renditions';

/** The body-like fields, shown first and with their line breaks kept. */
const PROSE_FIELDS = new Set(['body', 'textBody', 'altText']);

/** Nested snapshots that get their own section rather than a JSON cell. */
const NESTED_FIELDS = new Set(['companionPost']);

/** One snapshot value as text. The snapshot is untrusted JSON, so every shape is handled explicitly. */
export function display(key: string, value: unknown): string {
  if (value === null || value === undefined || value === '') {
    return '—';
  }
  if (typeof value === 'boolean') {
    return value ? 'yes' : 'no';
  }
  if (typeof value === 'number') {
    return String(value);
  }
  if (typeof value === 'string') {
    return key.endsWith('At') ? timestamp(value) : value;
  }
  if (Array.isArray(value)) {
    return value.length === 0 ? 'none' : value.map((item) => display('', item)).join(', ');
  }
  return JSON.stringify(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A snapshot's fields as a definition list, prose first. */
export function FieldList({
  fields,
  label,
}: {
  fields: Record<string, unknown> | undefined;
  label: string;
}) {
  const entries = Object.entries(fields ?? {})
    .filter(([key]) => !NESTED_FIELDS.has(key))
    .sort(([a], [b]) => Number(PROSE_FIELDS.has(b)) - Number(PROSE_FIELDS.has(a)));
  if (entries.length === 0) {
    return <p className="text-text-muted">The server returned no fields for {label}.</p>;
  }
  return (
    <dl className="divide-y divide-border rounded-md border border-border">
      {entries.map(([key, value]) => (
        <div key={key} className="grid gap-4 px-12 py-8 sm:grid-cols-[12rem_1fr]">
          <dt className="text-xs font-medium text-text-muted">{humanise(key)}</dt>
          <dd
            className={
              PROSE_FIELDS.has(key)
                ? 'whitespace-pre-wrap break-words text-text'
                : 'break-all text-text'
            }
          >
            {display(key, value)}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** The animated original is not fetched while blurred. Reveal is still the existing audited snapshot choice. */
export function GifMedia({
  item,
  revealed,
  description,
}: {
  item: MediaView;
  revealed: boolean;
  description: string;
}) {
  const [failed, setFailed] = useState<string | null>(null);
  if (!revealed)
    return <p className="text-text-muted">GIF animation hidden until you choose to show media.</p>;
  const url = currentGifOriginal(item);
  if (!url || failed === url)
    return (
      <p role="alert" className="text-text-muted">
        The current GIF animation is unavailable. Read the content again for a fresh preview; a
        still image is not an animation review.
      </p>
    );
  return (
    <div className="overflow-hidden rounded-sm bg-surface-sunken">
      {/* eslint-disable-next-line @next/next/no-img-element, jsx-a11y/no-noninteractive-element-interactions -- native signed GIF; passive error event is not an interaction */}
      <img
        src={url}
        alt={description}
        className="max-h-80 w-full object-contain"
        referrerPolicy="no-referrer"
        onError={() => setFailed(url)}
      />
      <p className="text-text-muted">Animated GIF original. Blur media again to stop showing it.</p>
    </div>
  );
}

/** Current native image/poster and HLS only. The existing deliberate unblur policy is unchanged. */
export function NonGifMedia({
  item,
  revealed,
  description,
}: {
  item: MediaView;
  revealed: boolean;
  description: string;
}) {
  const [failedImage, setFailedImage] = useState<string | null>(null);
  const [expiredStream, setExpiredStream] = useState<string | null>(null);
  const { image, stream } = currentNonGifRenditions(item);
  if (item.kind !== 'IMAGE' && item.kind !== 'VIDEO')
    return (
      <p className="text-text-muted">
        Preview is not supported for this media type in the console.
      </p>
    );
  if (item.status !== 'READY')
    return (
      <p className="text-text-muted">
        {humanise(item.kind)} {shortId(item.id)} is {humanise(item.status).toLowerCase()}
        {item.failureCode ? ` (${item.failureCode})` : ''}; there is nothing to display.
      </p>
    );
  return (
    <div className="space-y-4">
      {image && failedImage !== image.url ? (
        <div className="overflow-hidden rounded-sm bg-surface-sunken">
          {/* eslint-disable-next-line @next/next/no-img-element, jsx-a11y/no-noninteractive-element-interactions -- native signed image; passive error event is not an interaction */}
          <img
            src={image.url}
            alt={description}
            className={`max-h-80 w-full object-contain ${revealed ? '' : 'blur-xl'}`}
            referrerPolicy="no-referrer"
            onError={() => setFailedImage(image.url)}
          />
          {item.kind === 'VIDEO' ? (
            <p className="text-text-muted">Poster frame only; not video playback.</p>
          ) : null}
        </div>
      ) : (
        <p role="alert" className="text-text-muted">
          The current {item.kind === 'VIDEO' ? 'poster' : 'image'} preview is unavailable. Read the
          content again for a fresh preview.
        </p>
      )}
      {item.kind === 'VIDEO' && revealed ? (
        stream && expiredStream !== stream.url ? (
          <a
            href={stream.url}
            target="_blank"
            rel="noreferrer noopener"
            className="nx-focusable rounded-sm text-accent-text underline"
            onClick={(event) => {
              const latest = currentNonGifRenditions(item).stream;
              if (latest?.url !== stream.url) {
                event.preventDefault();
                setExpiredStream(stream.url);
              }
            }}
          >
            Open the video stream (plays where the browser supports HLS)
          </a>
        ) : (
          <p role="alert" className="text-text-muted">
            The current video stream is unavailable. Read the content again for a fresh link.
          </p>
        )
      ) : null}
    </div>
  );
}

/**
 * The target's media, blurred until the reviewer chooses to look.
 *
 * Blur by default (`MODERATION_SYSTEM.md` §11.3): a reviewer working a queue should not be shown graphic
 * media they did not ask to see. Unblurring happens in the browser and is not a separate audited read — the
 * snapshot read that minted these URLs was — and the panel says so. The URLs are short-lived; reading the
 * snapshot again mints new ones.
 *
 * Video: the console has no HLS player, so a video shows its poster frame, and the adaptive stream is
 * offered as a link that plays where the browser supports HLS natively. Nothing pretends to play.
 */
export function MediaGallery({ media }: { media: MediaView[] }) {
  const [revealed, setRevealed] = useState(false);
  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center gap-8">
        <button
          type="button"
          className="nx-btn-secondary"
          aria-pressed={revealed}
          onClick={() => setRevealed((value) => !value)}
        >
          {revealed ? 'Blur media again' : `Show media (${media.length})`}
        </button>
        <p className="text-xs text-text-subtle">
          Blurred by default. The links expire shortly; read the content again for fresh ones.
        </p>
      </div>
      <ul className="grid gap-12 sm:grid-cols-2">
        {media.map((raw, index) => {
          const item = galleryItem(raw);
          if (!item)
            return (
              <li
                key={index}
                role="alert"
                className="rounded-md border border-border p-8 text-xs text-text-muted"
              >
                This media entry could not be confirmed.
              </li>
            );
          const description = item.altText?.length
            ? item.altText
            : `${humanise(item.kind)} ${index + 1}; the author gave no description`;
          return (
            <li key={item.id} className="space-y-4 rounded-md border border-border p-8 text-xs">
              {item.kind === 'GIF' ? (
                <GifMedia item={item} revealed={revealed} description={description} />
              ) : (
                <NonGifMedia item={item} revealed={revealed} description={description} />
              )}
              <p className="text-text-muted">
                {humanise(item.kind)}
                {item.durationMs ? ` · ${Math.round(item.durationMs / 1000)} s` : ''}
                {item.width && item.height ? ` · ${item.width}×${item.height}` : ''}
              </p>
              <p className="whitespace-pre-wrap break-words text-text">
                {item.altText ? `Alt text: ${item.altText}` : 'No alt text.'}
              </p>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/**
 * A content snapshot: the target's fields, its context, its media, its label and the open cases about it.
 *
 * Shared by the content lookup and the case page, so one piece of content reads the same way on both.
 */
export function SnapshotView({
  snapshot,
  headingPrefix,
}: {
  snapshot: ContentSnapshot;
  /** Keeps heading ids unique when two snapshots could share a page. */
  headingPrefix: string;
}) {
  const content = snapshot.content;
  const companion = content && isRecord(content.companionPost) ? content.companionPost : undefined;
  const context = snapshot.context;
  const media = Array.isArray(snapshot.media) ? snapshot.media : null;
  const id = (suffix: string) => `${headingPrefix}-${suffix}`;

  return (
    <div className="space-y-16 text-sm">
      <dl className="flex flex-wrap gap-x-16 gap-y-4 text-xs text-text-muted">
        <div>
          <dt className="inline font-medium">Target: </dt>
          <dd className="inline" title={snapshot.targetId}>
            {humanise(snapshot.targetType)} {shortId(snapshot.targetId)}
          </dd>
        </div>
        <div>
          <dt className="inline font-medium">Author / owner: </dt>
          <dd className="inline">
            {snapshot.ownerId ? (
              <Link
                href={`/users/${snapshot.ownerId}`}
                className="nx-focusable rounded-sm text-accent-text underline"
                title={snapshot.ownerId}
              >
                {shortId(snapshot.ownerId)}
              </Link>
            ) : (
              'none recorded'
            )}
          </dd>
        </div>
        <div>
          <dt className="inline font-medium">Read: </dt>
          <dd className="inline">{timestamp(snapshot.readAt)}</dd>
        </div>
      </dl>

      <section aria-labelledby={id('snapshot')}>
        <h3 id={id('snapshot')} className="mb-8 text-sm font-semibold text-text">
          Snapshot
        </h3>
        <FieldList fields={content} label="this target" />
      </section>

      {companion ? (
        <section aria-labelledby={id('companion')}>
          <h3 id={id('companion')} className="mb-8 text-sm font-semibold text-text">
            Companion post
          </h3>
          <p className="mb-8 text-xs text-text-muted">
            A short video is a surface over this post: its caption, media and engagement live here.
          </p>
          <FieldList fields={companion} label="the companion post" />
        </section>
      ) : null}

      {context &&
      (context.parentPost ||
        context.parentComment ||
        context.originalPost ||
        context.threadDepth !== undefined) ? (
        <section aria-labelledby={id('context')}>
          <h3 id={id('context')} className="mb-8 text-sm font-semibold text-text">
            Context
          </h3>
          <div className="space-y-12">
            {context.threadDepth !== undefined && context.threadDepth !== null ? (
              <p className="text-text-muted">
                {context.threadDepth === 0
                  ? 'A top-level comment on the post below.'
                  : `A reply, ${context.threadDepth}${context.threadDepthCapped ? ' or more' : ''} level(s) down the thread.`}
              </p>
            ) : null}
            {context.parentComment ? (
              <div>
                <h4 className="mb-4 text-xs font-semibold text-text-muted">In reply to</h4>
                <FieldList fields={context.parentComment} label="the parent comment" />
              </div>
            ) : null}
            {context.parentPost ? (
              <div>
                <h4 className="mb-4 text-xs font-semibold text-text-muted">On the post</h4>
                <FieldList fields={context.parentPost} label="the post" />
              </div>
            ) : null}
            {context.originalPost ? (
              <div>
                <h4 className="mb-4 text-xs font-semibold text-text-muted">Reposting or quoting</h4>
                <FieldList fields={context.originalPost} label="the original post" />
              </div>
            ) : null}
          </div>
        </section>
      ) : null}

      <section aria-labelledby={id('media')}>
        <h3 id={id('media')} className="mb-8 text-sm font-semibold text-text">
          Media
        </h3>
        {snapshot.mediaWithheld === true ? (
          <p className="text-text-muted">
            This target has media, and rendering it needs <code>media:asset:read:case</code>, which
            your roles don&rsquo;t include.
          </p>
        ) : snapshot.mediaWithheld !== false || media === null ? (
          <p role="alert" className="text-text-muted">
            The current media permission or list could not be confirmed. Read the content again.
          </p>
        ) : media.length === 0 ? (
          <p className="text-text-muted">No media on this target, or none still live.</p>
        ) : (
          <MediaGallery
            key={`${snapshot.targetType}:${snapshot.targetId}:${snapshot.readAt}`}
            media={media}
          />
        )}
      </section>

      <section aria-labelledby={id('labels')}>
        <h3 id={id('labels')} className="mb-8 text-sm font-semibold text-text">
          Active safety label
        </h3>
        {snapshot.labels.length === 0 ? (
          <p className="text-text-muted">None. The content is not labelled.</p>
        ) : (
          <ul className="space-y-4">
            {snapshot.labels.map((label) => (
              <li key={label.labelId} className="flex flex-wrap items-center gap-8">
                <span className="nx-pill-warning">{humanise(label.labelType)}</span>
                {label.reason ? <span>{label.reason}</span> : null}
                <span className="text-xs text-text-subtle">
                  applied {timestamp(label.appliedAt)}
                </span>
                {label.caseId ? (
                  <Link
                    href={`/cases/${label.caseId}`}
                    className="nx-focusable rounded-sm text-xs text-accent-text underline"
                  >
                    case {shortId(label.caseId)}
                  </Link>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby={id('open-cases')}>
        <h3 id={id('open-cases')} className="mb-8 text-sm font-semibold text-text">
          Open cases
        </h3>
        {snapshot.openCases.length === 0 ? (
          <p className="text-text-muted">
            None that your queues and opt-outs admit. Specialist queues your roles do not reach are
            excluded by the server.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="nx-table">
              <caption className="sr-only">Open cases about this target</caption>
              <thead>
                <tr>
                  <th scope="col">Case</th>
                  <th scope="col">Reason</th>
                  <th scope="col">Severity</th>
                  <th scope="col">Status</th>
                  <th scope="col">Opened</th>
                </tr>
              </thead>
              <tbody>
                {snapshot.openCases.map((openCase) => (
                  <tr key={openCase.caseId}>
                    <td>
                      <Link
                        href={`/cases/${openCase.caseId}`}
                        className="nx-focusable rounded-sm text-accent-text underline"
                        title={openCase.caseId}
                      >
                        {shortId(openCase.caseId)}
                      </Link>
                    </td>
                    <td>{humanise(openCase.reason)}</td>
                    <td>
                      <span className={severityPill(openCase.severity)}>{openCase.severity}</span>
                    </td>
                    <td>{humanise(openCase.status)}</td>
                    <td className="text-xs">{timestamp(openCase.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
