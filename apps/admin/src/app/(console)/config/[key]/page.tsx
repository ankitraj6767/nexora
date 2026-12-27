import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { shortId, timestamp } from '@/lib/format';
import { queryOf } from '@/lib/read';
import { CONFIG_KEY } from '../config-receipt';
import { selectedCursor, readSelectedSetting, readSettingHistory } from './config-detail-read';
import { Empty, Panel, ReadFailure } from '../../Panel';
import { ConfigEditor } from '../ConfigEditor';

export const metadata: Metadata = { title: 'Setting history' };

/**
 * One setting and its bounded history, newest first — including reverts, which have no new value.
 *
 * The history is where the written reasons live, so "who raised the upload limit, and why" is answerable
 * without the audit search (which needs a different permission).
 */
export default async function SettingPage({
  params,
  searchParams,
}: {
  params: Promise<{ key: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { key } = await params;
  // Route parameters are already decoded by Next. Never decode again or broaden an invalid key.
  if (!CONFIG_KEY.test(key))
    return (
      <>
        <h1 className="text-xl">Setting history</h1>
        <p role="alert" className="mb-16 text-sm text-danger">
          The selected setting key is invalid. No setting was requested.
        </p>
        <Link href="/config" prefetch={false} className="nx-btn-ghost">
          All settings
        </Link>
      </>
    );
  const cursor = selectedCursor((await searchParams).cursor);
  const encoded = encodeURIComponent(key);
  const [setting, history] = await Promise.all([
    readSelectedSetting(key),
    readSettingHistory(key, cursor),
  ]);
  if (setting.status === 'not-found') {
    notFound();
  }

  return (
    <>
      <div className="mb-16 flex flex-wrap items-center gap-12">
        <h1 className="text-xl">
          <code>{key}</code>
        </h1>
        <Link href="/config" prefetch={false} className="nx-btn-ghost ml-auto">
          All settings
        </Link>
      </div>

      <Panel
        title="Current"
        description={setting.status === 'ok' ? setting.data.description : undefined}
      >
        {setting.status !== 'ok' ? (
          <ReadFailure result={setting} permission="config:read" />
        ) : (
          <div className="space-y-16 p-16">
            <dl className="grid gap-12 text-sm sm:grid-cols-4">
              <Field label="Effective">
                <code>{setting.data.effectiveValue}</code>
              </Field>
              <Field label="Default">
                <code>{setting.data.defaultValue}</code>
              </Field>
              <Field label="Bounds">
                <code>
                  {setting.data.min}–{setting.data.max}
                </code>
              </Field>
              <Field label="Version">{setting.data.version}</Field>
            </dl>
            <ConfigEditor setting={setting.data} />
          </div>
        )}
      </Panel>

      <Panel title="History" description="Newest first. A revert has no new value.">
        {history.status !== 'ok' ? (
          <ReadFailure result={history} permission="config:read" />
        ) : history.data.items.length === 0 ? (
          <Empty>No changes were returned on this history page.</Empty>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="nx-table">
                <caption className="sr-only">Changes to {key}</caption>
                <thead>
                  <tr>
                    <th scope="col">When</th>
                    <th scope="col">Version</th>
                    <th scope="col">From</th>
                    <th scope="col">To</th>
                    <th scope="col">By</th>
                    <th scope="col">Why</th>
                  </tr>
                </thead>
                <tbody>
                  {history.data.items.map((entry) => (
                    <tr key={entry.id}>
                      <td className="text-xs">{timestamp(entry.changedAt)}</td>
                      <td className="nx-num">{entry.version}</td>
                      <td>
                        <code>{entry.oldValue ?? 'default'}</code>
                      </td>
                      <td>
                        <code>{entry.newValue ?? 'default (reverted)'}</code>
                      </td>
                      <td title={entry.changedBy}>{shortId(entry.changedBy)}</td>
                      <td className="whitespace-pre-wrap text-xs">{entry.reason ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
        {cursor !== undefined || (history.status === 'ok' && history.data.nextCursor) ? (
          <nav
            aria-label="History pagination"
            className="flex flex-wrap items-center gap-8 border-t border-border px-16 py-12"
          >
            {cursor !== undefined ? (
              <Link href={`/config/${encoded}`} prefetch={false} className="nx-btn-ghost">
                Back to the first page
              </Link>
            ) : null}
            {history.status === 'ok' && history.data.nextCursor ? (
              <Link
                href={`/config/${encoded}${queryOf({ cursor: history.data.nextCursor })}`}
                prefetch={false}
                className="nx-btn-secondary ml-auto"
              >
                Next page
              </Link>
            ) : null}
          </nav>
        ) : null}
      </Panel>
    </>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs font-medium uppercase tracking-wide text-text-muted">{label}</dt>
      <dd className="mt-2 text-text">{children}</dd>
    </div>
  );
}
