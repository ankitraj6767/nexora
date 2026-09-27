// Runtime configuration for every Nexora k6 script.
//
// Everything is read from __ENV (k6's own environment accessor, populated from the shell environment
// and from `-e KEY=value`). Nothing here reads process.env: k6 has no such object, and the repo hygiene
// check forbids NEXORA_* reads through it.

function env(name, fallback) {
  const value = __ENV[name];
  return value === undefined || value === '' ? fallback : value;
}

function envNumber(name, fallback) {
  const raw = env(name, undefined);
  if (raw === undefined) return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) {
    throw new Error(`${name} must be a number, got '${raw}'`);
  }
  return parsed;
}

function envBool(name, fallback) {
  const raw = env(name, undefined);
  if (raw === undefined) return fallback;
  return raw === '1' || raw.toLowerCase() === 'true' || raw.toLowerCase() === 'yes';
}

const baseUrl = env('K6_BASE_URL', env('LOAD_BASE_URL', 'http://localhost:8080')).replace(
  /\/+$/,
  '',
);

export const config = {
  baseUrl,
  wsUrl: env('LOAD_WS_URL', 'ws://localhost:8081/ws'),
  // Label only: goes into tags and the results file name. Never changes behaviour.
  envName: env('LOAD_ENV', 'local'),
  profile: env('LOAD_PROFILE', 'smoke').toLowerCase(),
  // Relative paths resolve against tests/load/lib/ (k6 resolves open() relative to the calling module),
  // so an absolute path is the unambiguous choice when overriding.
  accountsFile: env('LOAD_ACCOUNTS_FILE', '../.accounts/accounts.json'),
  appVersion: env('LOAD_APP_VERSION', '0.1.0'),
  platform: env('LOAD_PLATFORM', 'web'),

  // Profile shape overrides. Empty means "use the profile's default".
  vus: envNumber('LOAD_VUS', undefined),
  wsVus: envNumber('LOAD_WS_VUS', undefined),
  duration: env('LOAD_DURATION', undefined),
  ramp: env('LOAD_RAMP', undefined),
  hold: env('LOAD_HOLD', undefined),
  rampDown: env('LOAD_RAMP_DOWN', undefined),
  // `vus` (ramping-vus + pacing) or `arrival` (constant-arrival-rate) for the write scenarios.
  writeExecutor: env('LOAD_WRITE_EXECUTOR', 'vus'),
  scenarios: env('LOAD_SCENARIOS', ''),

  // Think time between reads, seconds, uniformly random in [min, max].
  thinkMin: envNumber('LOAD_THINK_MIN', 1),
  thinkMax: envNumber('LOAD_THINK_MAX', 3),

  // Realtime session shape.
  wsHoldSeconds: envNumber('LOAD_WS_HOLD', undefined),
  wsPingSeconds: envNumber('LOAD_WS_PING_INTERVAL', 10),
  wsSendMessage: envBool('LOAD_WS_SEND', true),
  // Must be under the gateway's auth deadline (NEXORA_REALTIME_AUTH_DEADLINE, 5s by default).
  wsReadyTimeoutMs: envNumber('LOAD_WS_READY_TIMEOUT_MS', 4500),

  // Refresh access tokens in-run when a VU owns its account exclusively. See lib/accounts.js.
  refreshTokens: envBool('LOAD_REFRESH_TOKENS', true),
  allowStaleTokens: envBool('LOAD_ALLOW_STALE_TOKENS', false),
  debug: envBool('LOAD_DEBUG', false),
};

export { env, envNumber, envBool };
