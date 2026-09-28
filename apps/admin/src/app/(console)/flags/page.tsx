import type { Metadata } from 'next';
import { apiOrForbidden } from '@/lib/api';
import { humanise, timestamp } from '@/lib/format';
import type { FlagView, StaleFlag } from '@/lib/types';
import { Panel, NoAccess, Empty } from '../Panel';
import { RolloutEditor } from './RolloutEditor';

export const metadata: Metadata = { title: 'Feature flags' };

/**
 * Feature flags: the definitions, the stale list, and the rollout controls.
 *
 * <h2>Three permissions, three kinds of access</h2>
 * Reading needs `flags:read`, which every staff role holds — an on-call engineer diagnosing "why can't
 * this user see X" must not need write access to look. Changing a rollout needs `flags:write`; changing a
 * kill switch additionally needs `flags:killswitch:write`. Both writes are `OPERATIONS_ADMIN` and
 * `SUPER_ADMIN` only. Every editor is rendered for every reader, and a refusal names the permission.
 *
 * <h2>Kill switches are listed first</h2>
 * During an incident the question is "which switch turns this off", and scanning past thirty release
 * flags to find it costs the minutes a kill switch exists to save.
 *
 * <h2>Targeting rules: the count, not the rules</h2>
 * `FlagView` carries `ruleCount` and there is no endpoint that returns the rules themselves, so this
 * screen says how many rules a flag has — enough to know the percentage is not the whole story — and not
 * what they are. It is a read gap, named rather than papered over. Editing targeting (`flags:targeting:write`)
 * has no route at all.
 */
export default async function FlagsPage() {
  const [flags, stale] = await Promise.all([
    apiOrForbidden<FlagView[]>('/api/v1/admin/flags'),
    apiOrForbidden<StaleFlag[]>('/api/v1/admin/flags/stale'),
  ]);

  const ordered =
    flags === null
      ? null
      : flags
          .slice()
          .sort(
            (a, b) => Number(b.killSwitch) - Number(a.killSwitch) || a.key.localeCompare(b.key),
          );

  return (
    <>
      <h1 className="mb-16 text-xl">Feature flags</h1>

      <Panel
        title="Flags"
        description="Kill switches first. Changes publish to every instance before the request returns."
      >
        {ordered === null ? (
          <NoAccess permission="flags:read" />
        ) : ordered.length === 0 ? (
          <Empty hint="Flags are defined by migrations, not created from the console.">
            No flags are defined.
          </Empty>
        ) : (
          <ul className="divide-y divide-border">
            {ordered.map((flag) => (
              <li
                key={flag.key}
                id={`flag-${flag.key}`}
                className="scroll-mt-64 px-16 py-12 text-sm"
              >
                <div className="flex flex-wrap items-center gap-8">
                  <code className="font-medium text-text">{flag.key}</code>
                  <span className={flag.killSwitch ? 'nx-pill-warning' : 'nx-pill-neutral'}>
                    {flag.killSwitch ? 'kill switch' : humanise(flag.type)}
                  </span>
                  {flag.enabled ? (
                    <span className="nx-pill-success">on · {flag.rolloutPercent}%</span>
                  ) : (
                    <span className={flag.killSwitch ? 'nx-pill-danger' : 'nx-pill-neutral'}>
                      off
                    </span>
                  )}
                  <span className="text-xs text-text-muted">
                    {flag.ruleCount === 0
                      ? 'no targeting rules'
                      : `${flag.ruleCount} targeting rule(s), evaluated before the percentage`}
                  </span>
                </div>
                <details className="mt-8">
                  <summary className="nx-focusable cursor-pointer rounded-sm text-xs font-medium text-accent-text">
                    {flag.killSwitch ? 'Kill switch control' : 'Edit rollout'}
                  </summary>
                  <div className="mt-8 rounded-md border border-border p-12">
                    <RolloutEditor flag={flag} />
                  </div>
                </details>
              </li>
            ))}
          </ul>
        )}
      </Panel>

      <Panel
        title="Stale flags"
        description="Release and experiment flags at 100% for more than 60 days. Delete them from the code."
      >
        {stale === null ? (
          <NoAccess permission="flags:read" />
        ) : stale.length === 0 ? (
          <Empty hint="Kill switches never appear here — at 100% they are doing their job.">
            No stale flags.
          </Empty>
        ) : (
          <table className="nx-table">
            <thead>
              <tr>
                <th scope="col">Flag</th>
                <th scope="col">Description</th>
                <th scope="col">At 100% since</th>
              </tr>
            </thead>
            <tbody>
              {stale.map((flag) => (
                <tr key={flag.key}>
                  <td>
                    <code>{flag.key}</code>
                  </td>
                  <td>{flag.description ?? '—'}</td>
                  <td>{timestamp(flag.fullyRolledOutAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Panel>

      <Panel title="Targeting rules" description="Read-only, and only partly available.">
        <Empty hint="The flag list reports how many rules each flag has. No route returns the rules themselves, and none writes them (flags:targeting:write is catalogued and unreachable).">
          The rules behind each count cannot be shown yet.
        </Empty>
      </Panel>
    </>
  );
}
