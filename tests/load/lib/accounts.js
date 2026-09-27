// Test accounts, loaded once in the init context from the file tests/load/provision-accounts.sh writes.
//
// Assignment: VU n (exec.vu.idInTest, which is unique across every instance of a distributed run)
// uses account (n - 1) mod N. When N >= the number of VUs the run can reach, every VU owns its account
// exclusively, and only then is in-run token refresh safe: refresh tokens rotate, and two VUs refreshing
// the same family would replay each other's consumed token and get the whole family revoked.
import { SharedArray } from 'k6/data';
import exec from 'k6/execution';
import encoding from 'k6/encoding';
import http from 'k6/http';
import { config } from './config.js';
import { tokenRefreshes, tokenRefreshFailed } from './metrics.js';

const doc = new SharedArray('nexora-accounts', () => {
  let raw;
  try {
    raw = open(config.accountsFile);
  } catch (e) {
    throw new Error(
      `Cannot read accounts file '${config.accountsFile}'. Run tests/load/provision-accounts.sh first ` +
        `(or set LOAD_ACCOUNTS_FILE to an absolute path). Cause: ${e}`,
    );
  }
  const parsed = JSON.parse(raw);
  const accounts = (parsed.accounts || []).filter((a) => a.accessToken && a.userId);
  if (!accounts.length) throw new Error(`No usable accounts in ${config.accountsFile}`);
  return accounts.map((a) => ({
    ...a,
    _tokensIssuedAt: parsed.tokensIssuedAt || null,
    _baseUrl: parsed.baseUrl,
  }));
});

export const accountCount = doc.length;

export function allAccounts() {
  return doc;
}

// Seed posts from every account: the targets for reactions, comments and post detail.
export function seedPostIds() {
  return doc.map((a) => a.postId).filter(Boolean);
}

// The most VUs the configured scenarios can reach at once.
export function maxConcurrentVus(options) {
  const scenarios = (options && options.scenarios) || {};
  return Object.values(scenarios).reduce((sum, s) => {
    const fromStages = (s.stages || []).reduce((m, st) => Math.max(m, st.target || 0), 0);
    return sum + Math.max(s.vus || 0, s.maxVUs || 0, s.startVUs || 0, fromStages);
  }, 0);
}

// Per-VU mutable state. Module scope is per VU in k6, so this is never shared between VUs.
let mine = null;
let exclusive = null;

function decodeExp(jwt) {
  try {
    const payload = jwt.split('.')[1];
    const json = JSON.parse(encoding.b64decode(payload, 'rawurl', 's'));
    return typeof json.exp === 'number' ? json.exp : null;
  } catch (_) {
    return null;
  }
}

export function account() {
  if (mine === null) {
    const index = (exec.vu.idInTest - 1) % doc.length;
    const a = doc[index];
    mine = {
      index,
      handle: a.handle,
      userId: a.userId,
      deviceId: a.deviceId,
      postId: a.postId,
      conversationId: a.conversationId,
      partnerUserId: a.partnerUserId,
      accessToken: a.accessToken,
      refreshToken: a.refreshToken,
      exp: decodeExp(a.accessToken),
    };
    exclusive = doc.length >= maxConcurrentVus(exec.test.options);
  }
  return mine;
}

export function ownsAccountExclusively() {
  account();
  return exclusive;
}

// Returns a usable access token, refreshing it first when it is within 60 s of expiry and this VU
// owns the account. When the account is shared the token is returned as is; an expired one then shows
// up as 401s in nexora_auth_rejected rather than as a refresh storm that revokes the session family.
export function accessToken() {
  const a = account();
  const now = Math.floor(Date.now() / 1000);
  if (a.exp !== null && a.exp - now < 60 && exclusive && config.refreshTokens && a.refreshToken) {
    refresh(a);
  }
  return a.accessToken;
}

function refresh(a) {
  const res = http.post(
    `${config.baseUrl}/api/v1/auth/refresh`,
    JSON.stringify({ refreshToken: a.refreshToken }),
    {
      headers: {
        'Content-Type': 'application/json',
        'X-Nexora-Platform': config.platform,
        'X-Nexora-App-Version': config.appVersion,
        'X-Nexora-Device-Id': a.deviceId,
      },
      tags: { name: 'auth.refresh', phase: 'main' },
    },
  );
  if (res.status === 200) {
    const body = res.json();
    a.accessToken = body.accessToken;
    a.refreshToken = body.refreshToken;
    a.exp = decodeExp(a.accessToken);
    tokenRefreshes.add(1);
  } else {
    // Do not retry with the same token: a second attempt outside the leeway window is a replay.
    a.refreshToken = null;
    tokenRefreshFailed.add(1, { status: String(res.status) });
  }
}

// Shared by every scenario's setup(): fails early and loudly when the file cannot work for this run.
export function describeAccounts(options) {
  const vus = maxConcurrentVus(options);
  const issued = doc[0]._tokensIssuedAt;
  const ageMinutes = issued ? (Date.now() - Date.parse(issued)) / 60000 : null;
  const notes = [];
  if (doc[0]._baseUrl && doc[0]._baseUrl.replace(/\/+$/, '') !== config.baseUrl) {
    notes.push(
      `accounts were provisioned against ${doc[0]._baseUrl}, but this run targets ${config.baseUrl}`,
    );
  }
  if (ageMinutes !== null && ageMinutes > 14) {
    notes.push(
      `access tokens were issued ${ageMinutes.toFixed(0)} min ago (TTL 15 min); ` +
        `run tests/load/provision-accounts.sh --refresh`,
    );
  }
  if (doc.length < vus) {
    notes.push(
      `${doc.length} accounts for up to ${vus} VUs: accounts are shared, in-run token refresh is off, ` +
        `and per-account write budgets and the 5-socket-per-account realtime cap are shared too`,
    );
  }
  return { accounts: doc.length, plannedVus: vus, tokenAgeMinutes: ageMinutes, notes };
}
