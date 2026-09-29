import type { Metadata } from 'next';
import { apiOrForbidden } from '@/lib/api';
import { humanise, timestamp } from '@/lib/format';
import { read, type Read } from '@/lib/read';
import type { FlagRules, FlagView, StaleFlag } from '@/lib/types';
import { Panel, NoAccess, Empty, ReadFailure } from '../Panel';
import { RolloutEditor } from './RolloutEditor';
import { RulesEditor } from './RulesEditor';
import { describeRule } from './rules';

export const metadata: Metadata = { title: 'Feature flags' };

/**
 * Feature flags: the definitions, their targeting rules, the stale list, and the controls.
 *
 * <h2>Four permissions, four kinds of access</h2>
 * Reading — flags and their rules — needs `flags:read`, which every staff role holds: an on-call engineer
 * diagnosing "why can't this user see X" must not need write access to look. Changing a rollout needs
 * `flags:write`; changing targeting rules needs `flags:targeting:write`; either on a kill switch additionally
 * needs `flags:killswitch:write`. The writes are `OPERATIONS_ADMIN`, `ADMIN` and `SUPER_ADMIN`. Every editor is
 * rendered for every reader, and a refusal names the permission.
 *
 * <h2>Kill switches are listed first</h2>
 * During an incident the question is "which switch turns this off", and scanning past thirty release
 * flags to find it costs the minutes a kill switch exists to save. A flag of type kill switch has no rules
 * editor: the server reads only its master switch, so a rule on it would be saved and ignored.
 *
 * <h2>Rules are read only for flags that have some</h2>
 * `ruleCount` on the list says which flags have rules, so a flag with none renders an empty editor without a
 * request, and the page makes one rules read per targeted flag rather than one per flag.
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
  const rulesByFlag = new Map<string, Read<FlagRules>>(
    ordered === null
      ? []
      : await Promise.all(
          ordered
            .filter((flag) => flag.ruleCount > 0)
            .map(
              async (flag) =>
                [
                  flag.key,
                  await read<FlagRules>(
                    `/api/v1/admin/flags/${encodeURIComponent(flag.key)}/rules`,
                  ),
                ] as const,
            ),
        ),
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
            {ordered.map((flag) => {
              const isKillSwitchType = flag.type === 'KILL_SWITCH';
              const rules: Read<FlagRules> =
                flag.ruleCount === 0
                  ? {
                      status: 'ok',
                      data: { flagKey: flag.key, evaluable: !isKillSwitchType, rules: [] },
                    }
                  : (rulesByFlag.get(flag.key) ?? {
                      status: 'error',
                      message: 'The rules were not loaded.',
                    });
              return (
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
                  {rules.status === 'ok' && rules.data.rules.length > 0 ? (
                    <ol className="mt-8 list-decimal space-y-2 pl-24 text-xs text-text-muted">
                      {rules.data.rules.map((rule, index) => (
                        <li key={index}>{describeRule(rule)}</li>
                      ))}
                      <li>Otherwise → the {flag.rolloutPercent}% rollout</li>
                    </ol>
                  ) : null}
                  <details className="mt-8">
                    <summary className="nx-focusable cursor-pointer rounded-sm text-xs font-medium text-accent-text">
                      {flag.killSwitch ? 'Kill switch control' : 'Edit rollout'}
                    </summary>
                    <div className="mt-8 rounded-md border border-border p-12">
                      <RolloutEditor flag={flag} />
                    </div>
                  </details>
                  {isKillSwitchType ? (
                    <p className="mt-8 text-xs text-text-subtle">
                      Targeting is not evaluated for a kill switch: it is on or off for everybody.
                    </p>
                  ) : (
                    <details className="mt-8">
                      <summary className="nx-focusable cursor-pointer rounded-sm text-xs font-medium text-accent-text">
                        Edit targeting rules
                      </summary>
                      <div className="mt-8 rounded-md border border-border p-12">
                        {rules.status === 'ok' ? (
                          <RulesEditor flag={flag} initial={rules.data.rules} />
                        ) : (
                          <ReadFailure
                            result={rules}
                            permission="flags:read"
                            notFound="This flag no longer exists."
                          />
                        )}
                      </div>
                    </details>
                  )}
                </li>
              );
            })}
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
    </>
  );
}
