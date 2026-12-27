import type { Metadata } from 'next';
import Link from 'next/link';
import { shortTimestamp } from '@/lib/format';
import { readSettings } from './config-list-read';
import type { RuntimeSetting } from '@/lib/types';
import { Empty, Panel, ReadFailure } from '../Panel';
import { ConfigEditor } from './ConfigEditor';

export const metadata: Metadata = { title: 'Runtime configuration' };

/**
 * Runtime configuration: every overridable setting, its bounds, its default and what is enforced now.
 *
 * <h2>The catalogue is code, the overrides are data</h2>
 * Settings are defined in code with hard bounds; nothing can be added from here, only overridden inside
 * those bounds or reverted. `GET /meta/config` publishes the effective values, so a change here is what
 * clients are told as well as what the server enforces.
 *
 * Reading needs `config:read` (every staff role). Writing needs `config:write` (OPERATIONS_ADMIN, ADMIN,
 * SUPER_ADMIN), a fresh second factor and a written reason; `ratelimit.*` keys additionally need
 * `config:ratelimit:write`. Grouped by the key's first segment, rate limits first, because those are the
 * ones changed under pressure.
 */
export default async function ConfigPage() {
  const result = await readSettings();

  const groups = new Map<string, RuntimeSetting[]>();
  if (result.status === 'ok') {
    for (const setting of [...result.data].sort((a, b) => a.key.localeCompare(b.key))) {
      const group = setting.key.split('.')[0] ?? setting.key;
      groups.set(group, [...(groups.get(group) ?? []), setting]);
    }
  }
  const ordered = [...groups.entries()].sort(
    ([a], [b]) => Number(b === 'ratelimit') - Number(a === 'ratelimit') || a.localeCompare(b),
  );

  return (
    <>
      <h1 className="mb-16 text-xl">Runtime configuration</h1>

      {result.status !== 'ok' ? (
        <Panel title="Settings">
          <ReadFailure result={result} permission="config:read" />
        </Panel>
      ) : ordered.length === 0 ? (
        <Panel title="Settings">
          <Empty hint="Settings are defined in code; there is nothing to override in this build.">
            No overridable settings.
          </Empty>
        </Panel>
      ) : (
        ordered.map(([group, settings]) => (
          <Panel
            key={group}
            title={group}
            description={
              group === 'ratelimit'
                ? 'Rate limits. Writing needs config:ratelimit:write as well as config:write.'
                : undefined
            }
          >
            <ul className="divide-y divide-border">
              {settings.map((setting) => (
                <li key={setting.key} className="px-16 py-12 text-sm">
                  <div className="flex flex-wrap items-center gap-8">
                    <code className="font-medium text-text">{setting.key}</code>
                    {setting.override != null ? (
                      <span className="nx-pill-warning">
                        {setting.effectiveValue === setting.override
                          ? 'overridden'
                          : 'stored override not in effect'}
                      </span>
                    ) : (
                      <span className="nx-pill-neutral">default</span>
                    )}
                    <span className="nx-num text-text">{setting.effectiveValue}</span>
                    <span className="text-xs text-text-muted">
                      bounds {setting.min}–{setting.max} · default {setting.defaultValue}
                    </span>
                    <Link
                      href={`/config/${encodeURIComponent(setting.key)}`}
                      prefetch={false}
                      className="nx-focusable ml-auto rounded-sm text-xs font-medium text-accent-text underline"
                    >
                      History
                    </Link>
                  </div>
                  <p className="mt-4 text-text-muted">{setting.description}</p>
                  {setting.updatedAt ? (
                    <p className="mt-2 text-xs text-text-subtle">
                      Last changed {shortTimestamp(setting.updatedAt)} · version {setting.version}
                    </p>
                  ) : null}
                  <details className="mt-8">
                    <summary className="nx-focusable cursor-pointer rounded-sm text-xs font-medium text-accent-text">
                      Edit {setting.key}
                    </summary>
                    <div className="mt-8 rounded-md border border-border p-12">
                      <ConfigEditor setting={setting} />
                    </div>
                  </details>
                </li>
              ))}
            </ul>
          </Panel>
        ))
      )}
    </>
  );
}
