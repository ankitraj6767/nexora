// HTTP helpers: the headers every Nexora client sends, bounded `name` tags, and checks.
//
// Auth is a bearer token, exactly like scripts/smoke-*.sh and the mobile client. The web BFF's cookie +
// X-Nexora-Csrf double-submit applies only to requests through apps/web; nothing here goes through it.
import http from 'k6/http';
import { check, sleep } from 'k6';
import exec from 'k6/execution';
import { config } from './config.js';
import { account, accessToken } from './accounts.js';
import { authRejected, rateLimited } from './metrics.js';

// Idempotency-Key grammar is 8-128 chars of [A-Za-z0-9-_:.] (docs/api/API_SPEC.md section 1.3).
export function idempotencyKey(prefix) {
  const rand = Math.random().toString(36).slice(2, 10);
  return `k6-${prefix}-${exec.vu.idInTest}-${exec.vu.iterationInScenario}-${Date.now()}-${rand}`;
}

function headers(extra) {
  const a = account();
  return Object.assign(
    {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Authorization: `Bearer ${accessToken()}`,
      'X-Nexora-Platform': config.platform,
      'X-Nexora-App-Version': config.appVersion,
      'X-Nexora-Device-Id': a.deviceId,
    },
    extra || {},
  );
}

/**
 * One API call with a check on the expected status.
 *
 *   api('GET', '/api/v1/feed?limit=20', null, { name: 'feed.home', expect: 200 })
 *
 * `name` becomes the request's `name` tag, so /posts/{id} is one time series instead of one per id.
 * `idempotent: 'post'` attaches a fresh Idempotency-Key, which is what a real client's outbox does.
 * 429 and 401 are also counted into their own metrics so a run that tripped a limiter says so plainly.
 */
export function api(method, path, body, opts) {
  const o = opts || {};
  const extra = {};
  if (o.idempotent) extra['Idempotency-Key'] = idempotencyKey(o.idempotent);
  const params = {
    headers: headers(extra),
    tags: { name: o.name || `${method} ${path}`, phase: 'main' },
    timeout: o.timeout || '30s',
  };
  const payload = body === null || body === undefined ? null : JSON.stringify(body);
  const res = http.request(method, `${config.baseUrl}${path}`, payload, params);

  if (res.status === 429) {
    rateLimited.add(1, { name: params.tags.name });
  } else if (res.status === 401) {
    authRejected.add(1, { name: params.tags.name });
  }
  const expected = Array.isArray(o.expect) ? o.expect : [o.expect || 200];
  const label = `${params.tags.name} is ${expected.join('|')}`;
  const ok = check(
    res,
    { [label]: (r) => expected.includes(r.status) },
    { name: params.tags.name },
  );
  if (!ok && config.debug) {
    console.warn(`${params.tags.name}: HTTP ${res.status} ${String(res.body).slice(0, 200)}`);
  }
  return res;
}

export function json(res) {
  try {
    return res.json();
  } catch (_) {
    return null;
  }
}

export function think() {
  const min = config.thinkMin;
  const max = Math.max(min, config.thinkMax);
  sleep(min + Math.random() * (max - min));
}

// Sleeps out the rest of a paced iteration: start + pacing seconds. Skipped under an arrival-rate
// executor, where the executor itself sets the pace.
export function pace(startedAtMs, pacingSeconds) {
  if (config.writeExecutor === 'arrival' && config.profile !== 'smoke') return;
  const remaining = pacingSeconds - (Date.now() - startedAtMs) / 1000;
  if (remaining > 0) sleep(remaining);
}

export function pick(list) {
  return list.length ? list[Math.floor(Math.random() * list.length)] : null;
}
