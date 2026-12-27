import type { Metadata } from 'next';
import { humanise, timestamp } from '@/lib/format';
import Link from 'next/link';
import { policyVersion, readPolicy } from './policy-read';
import { Empty, Panel, ReadFailure } from '../Panel';

export const metadata: Metadata = { title: 'Moderation policy' };

function sla(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  if (minutes % 1440 === 0) return `${minutes / 1440} day${minutes === 1440 ? '' : 's'}`;
  if (minutes % 60 === 0) return `${minutes / 60} h`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

/**
 * The moderation policy: what each report reason means operationally, and how triage weighs signals.
 *
 * Read-only by design. Reviewers are judged against this document, so every reviewer can read it
 * (`moderation:case:read`); a new version is an insert into `moderation_policy`, reviewed like a migration, and
 * `moderation:policy:write` has no HTTP route. `?version=` shows the version a past decision cited, which is what
 * an appeal is judged against.
 */
export default async function PolicyPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const version = policyVersion((await searchParams).version);
  if (version === null)
    return (
      <>
        <h1 className="mb-4 text-xl">Moderation policy</h1>
        <p role="alert" className="mb-16 text-sm text-danger">
          The selected policy version is invalid. No policy was requested.
        </p>
        <Link
          href="/policy"
          prefetch={false}
          className="nx-focusable rounded-sm text-accent-text underline"
        >
          Review the current policy
        </Link>
      </>
    );
  const policy = await readPolicy(version);

  return (
    <>
      <h1 className="mb-4 text-xl">Moderation policy</h1>
      <p className="mb-16 max-w-prose text-sm text-text-muted">
        Severity, response time and routing for each report reason. Decisions use the policy version
        recorded for the case.
      </p>

      <Panel title="Version" description="Leave empty for the version in force now.">
        <form method="GET" className="flex flex-wrap items-end gap-8 p-16">
          <div>
            <label htmlFor="version" className="nx-label">
              Policy version
            </label>
            <input
              id="version"
              name="version"
              inputMode="numeric"
              className="nx-input w-[140px]"
              defaultValue={version === undefined ? '' : String(version)}
            />
          </div>
          <button type="submit" className="nx-btn-secondary">
            Show
          </button>
        </form>
      </Panel>

      {policy.status !== 'ok' ? (
        <Panel title="Policy">
          <ReadFailure
            result={policy}
            permission="moderation:case:read"
            notFound="There is no policy with that version."
          />
        </Panel>
      ) : (
        <>
          <Panel
            title={`${version === undefined ? 'Current policy · ' : ''}Version ${policy.data.version}`}
            description={`Effective from ${timestamp(policy.data.effectiveFrom)}${
              policy.data.effectiveTo
                ? ` until ${timestamp(policy.data.effectiveTo)}`
                : ', with no end date recorded'
            }.`}
          >
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-text-muted">
                  <th scope="col" className="px-16 py-8 font-medium">
                    Reason
                  </th>
                  <th scope="col" className="px-16 py-8 font-medium">
                    Severity
                  </th>
                  <th scope="col" className="px-16 py-8 font-medium">
                    Response time
                  </th>
                  <th scope="col" className="px-16 py-8 font-medium">
                    Queue
                  </th>
                  <th scope="col" className="px-16 py-8 font-medium">
                    Before review
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {policy.data.reasons.map((rule) => (
                  <tr key={rule.reason}>
                    <td className="px-16 py-8 font-medium">{humanise(rule.reason)}</td>
                    <td className="px-16 py-8">{rule.severity} / 5</td>
                    <td className="px-16 py-8">{sla(rule.slaMinutes)}</td>
                    <td className="px-16 py-8">
                      {humanise(rule.queue)}
                      {rule.escalation ? (
                        <span className="ml-8 text-xs text-text-muted">
                          ({humanise(rule.escalation)})
                        </span>
                      ) : null}
                    </td>
                    <td className="px-16 py-8">
                      {rule.autoAction ? humanise(rule.autoAction) : 'Nothing'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Panel>

          <Panel
            title="Triage weights"
            description="How each signal moves a case up or down its queue. Negative weights lower priority."
          >
            {Object.keys(policy.data.triageWeights).length === 0 ? (
              <Empty>This version sets no triage weights.</Empty>
            ) : (
              <dl className="grid grid-cols-1 gap-x-24 gap-y-8 p-16 sm:grid-cols-2">
                {Object.entries(policy.data.triageWeights).map(([signal, weight]) => (
                  <div
                    key={signal}
                    className="flex justify-between gap-12 border-b border-border py-4"
                  >
                    <dt className="text-text-muted">{humanise(signal)}</dt>
                    <dd className="font-mono">{weight}</dd>
                  </div>
                ))}
              </dl>
            )}
          </Panel>
        </>
      )}
    </>
  );
}
