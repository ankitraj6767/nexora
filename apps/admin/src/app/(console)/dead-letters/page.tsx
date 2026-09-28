import type { Metadata } from 'next';
import Link from 'next/link';
import { exactCount, relativeTime, shortId, shortTimestamp, timestamp } from '@/lib/format';
import { param, queryOf, read } from '@/lib/read';
import type { DeadLetterEntry, DeadLetterQueue, Page } from '@/lib/types';
import { CursorPager, Empty, Panel, ReadFailure, Stat } from '../Panel';

export const metadata: Metadata = { title: 'Dead-letter queue' };

const STATUSES = ['UNRESOLVED', 'RESOLVED', 'ALL'] as const;

/**
 * The dead-letter queue: events the outbox gave up on.
 *
 * <h2>Two reads</h2>
 * `/summary` answers "how bad is it" — the unresolved count, the oldest entry, and a breakdown by event
 * type and consumer, which is the question during an incident ("which handler"). The list is the entries
 * themselves, filterable by the same two fields; each breakdown row is a link that applies them.
 *
 * <h2>No payloads here</h2>
 * The list carries none, by design on the server. The payload is on the single entry's screen, which is
 * one entry at a time and is the read an operator needs before replaying.
 *
 * `admin:dead-letter:read` to look, `admin:dead-letter:resolve` to act — both OPERATIONS_ADMIN, ADMIN and
 * SUPER_ADMIN.
 */
export default async function DeadLettersPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = await searchParams;
  const status = param(raw.status);
  const eventType = param(raw.eventType);
  const consumer = param(raw.consumer);
  const cursor = param(raw.cursor);

  const [summary, list] = await Promise.all([
    read<DeadLetterQueue>(`/api/v1/admin/dead-letters/summary${queryOf({ eventType, consumer })}`),
    read<Page<DeadLetterEntry>>(
      `/api/v1/admin/dead-letters${queryOf({ status, eventType, consumer, cursor, limit: '50' })}`,
    ),
  ]);
  const filtered = eventType !== undefined || consumer !== undefined;

  return (
    <>
      <h1 className="mb-16 text-xl">Dead-letter queue</h1>

      <Panel
        title="Unresolved"
        description={
          filtered
            ? `Filtered to ${[eventType, consumer].filter(Boolean).join(' · ')}.`
            : 'Across every event type and consumer.'
        }
        action={
          filtered ? (
            <Link href="/dead-letters" className="nx-btn-ghost">
              Clear filters
            </Link>
          ) : null
        }
      >
        {summary.status !== 'ok' ? (
          <ReadFailure result={summary} permission="admin:dead-letter:read" />
        ) : (
          <div className="space-y-16 p-16">
            <div className="grid gap-12 sm:grid-cols-2">
              <Stat label="Unresolved" value={exactCount(summary.data.unresolved)} />
              <Stat
                label="Oldest"
                value={
                  summary.data.oldestCreatedAt ? relativeTime(summary.data.oldestCreatedAt) : '—'
                }
                hint={
                  summary.data.oldestCreatedAt ? timestamp(summary.data.oldestCreatedAt) : undefined
                }
              />
            </div>
            {summary.data.breakdown.length > 0 ? (
              <div className="overflow-x-auto">
                <table className="nx-table">
                  <caption className="sr-only">
                    Unresolved entries by event type and consumer
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col">Event type</th>
                      <th scope="col">Consumer</th>
                      <th scope="col">Unresolved</th>
                    </tr>
                  </thead>
                  <tbody>
                    {summary.data.breakdown.map((row) => (
                      <tr key={`${row.eventType}:${row.consumerName ?? ''}`}>
                        <td>
                          <Link
                            href={`/dead-letters${queryOf({ eventType: row.eventType, consumer: row.consumerName })}`}
                            className="nx-focusable rounded-sm text-accent-text underline"
                          >
                            <code>{row.eventType}</code>
                          </Link>
                        </td>
                        <td>
                          {row.consumerName ? (
                            <code>{row.consumerName}</code>
                          ) : (
                            <span className="text-text-muted" title="Failed before any handler ran">
                              none (producer side)
                            </span>
                          )}
                        </td>
                        <td className="nx-num">{exactCount(row.count)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
            {summary.data.note ? (
              <p className="rounded-md border border-border bg-surface-sunken p-12 text-xs text-text-muted">
                {summary.data.note}
              </p>
            ) : null}
          </div>
        )}
      </Panel>

      <Panel
        title="Entries"
        description="Newest first."
        action={
          <form method="GET" className="flex flex-wrap items-end gap-8">
            <div>
              <label htmlFor="status" className="nx-label">
                Status
              </label>
              <select
                id="status"
                name="status"
                className="nx-input"
                defaultValue={status ?? 'UNRESOLVED'}
              >
                {STATUSES.map((value) => (
                  <option key={value} value={value}>
                    {value.charAt(0) + value.slice(1).toLowerCase()}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="eventType" className="nx-label">
                Event type
              </label>
              <input
                id="eventType"
                name="eventType"
                className="nx-input"
                defaultValue={eventType ?? ''}
                placeholder="any"
              />
            </div>
            <div>
              <label htmlFor="consumer" className="nx-label">
                Consumer
              </label>
              <input
                id="consumer"
                name="consumer"
                className="nx-input"
                defaultValue={consumer ?? ''}
                placeholder="any"
              />
            </div>
            <button type="submit" className="nx-btn-secondary">
              Filter
            </button>
          </form>
        }
      >
        {list.status !== 'ok' ? (
          <ReadFailure result={list} permission="admin:dead-letter:read" />
        ) : list.data.items.length === 0 ? (
          <Empty hint="Filters match exactly. An empty queue is the normal state.">
            Nothing in the dead-letter queue matches.
          </Empty>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="nx-table">
                <caption className="sr-only">Dead-letter entries</caption>
                <thead>
                  <tr>
                    <th scope="col">Event</th>
                    <th scope="col">Consumer</th>
                    <th scope="col">Error</th>
                    <th scope="col">Attempts</th>
                    <th scope="col">Failed</th>
                    <th scope="col">Resolution</th>
                  </tr>
                </thead>
                <tbody>
                  {list.data.items.map((entry) => (
                    <tr key={entry.id}>
                      <th scope="row" className="font-medium">
                        <Link
                          href={`/dead-letters/${entry.id}`}
                          className="nx-focusable rounded-sm text-accent-text underline"
                        >
                          <code>{entry.eventType}</code>
                        </Link>
                        <span className="block text-xs text-text-subtle" title={entry.id}>
                          {shortId(entry.id)}
                        </span>
                      </th>
                      <td>{entry.consumerName ? <code>{entry.consumerName}</code> : '—'}</td>
                      <td className="max-w-sm truncate text-xs" title={entry.error}>
                        {entry.error ?? '—'}
                      </td>
                      <td className="nx-num">{entry.attempts}</td>
                      <td className="text-xs">{shortTimestamp(entry.createdAt)}</td>
                      <td>
                        {entry.resolvedAt ? (
                          <span className="nx-pill-neutral" title={entry.resolutionNote}>
                            resolved {shortTimestamp(entry.resolvedAt)}
                          </span>
                        ) : (
                          <span className="nx-pill-warning">unresolved</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <CursorPager
              path="/dead-letters"
              params={{ status, eventType, consumer, cursor }}
              nextCursor={list.data.nextCursor}
            />
          </>
        )}
      </Panel>
    </>
  );
}
