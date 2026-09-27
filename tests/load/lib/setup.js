// setup() shared by every entry script: confirm the target is up and say what the run is about to do.
import http from 'k6/http';
import exec from 'k6/execution';
import { config } from './config.js';
import { describeAccounts } from './accounts.js';

export function commonSetup() {
  const health = http.get(`${config.baseUrl}/actuator/health`, { tags: { name: 'setup.health' } });
  if (health.status !== 200) {
    exec.test.abort(`API not healthy at ${config.baseUrl}/actuator/health (HTTP ${health.status})`);
  }
  const info = describeAccounts(exec.test.options);
  console.log(
    `nexora load: profile=${config.profile} env=${config.envName} base=${config.baseUrl} ws=${config.wsUrl} ` +
      `accounts=${info.accounts} plannedVUs=${info.plannedVus}`,
  );
  for (const note of info.notes) console.warn(`nexora load: ${note}`);
  // Refresh tokens rotate, and k6 cannot write the rotated ones back to the file, so a file whose
  // access tokens have expired usually holds consumed refresh tokens too. Starting anyway produces a
  // run of 401s / 4401s that says nothing about the system. LOAD_ALLOW_STALE_TOKENS=1 overrides.
  if (info.tokenAgeMinutes !== null && info.tokenAgeMinutes > 14 && !config.allowStaleTokens) {
    exec.test.abort(
      `accounts file tokens are ${info.tokenAgeMinutes.toFixed(0)} min old (TTL 15 min). ` +
        `Run tests/load/provision-accounts.sh --refresh immediately before k6 run.`,
    );
  }
  return { startedAt: new Date().toISOString() };
}
