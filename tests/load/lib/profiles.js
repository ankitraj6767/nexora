// Load profiles: smoke, s1, s2, s3.
//
// The HTTP mix and the pass criteria are the ones in docs/testing/TEST_STRATEGY.md section 11:
//   70 % feed read · 10 % post detail · 8 % reaction · 5 % comment · 4 % post create · 3 % message
// Feed read and post detail share the `feed` scenario (a feed read opens a post 1 time in 8, which is
// 10/80), so `feed` gets 80 % of the HTTP VUs. Realtime sockets are counted separately from the HTTP
// VUs (LOAD_WS_VUS), because a held socket and a request loop are not the same unit of load.
//
// Nothing in this file is a capacity statement. A profile is a shape of traffic; whether a deployment
// survives it is only known from a recorded run in docs/operations/load-results/.
import { config } from './config.js';

export const ALL_SCENARIOS = ['feed', 'posts', 'reactions', 'comments', 'messaging', 'realtime'];

const MIX = { feed: 0.8, reactions: 0.08, comments: 0.05, posts: 0.04, messaging: 0.03 };

// Minimum seconds between two writes by one VU, chosen to stay under the per-account budgets in
// backend/platform/.../RateLimitPolicy.java (post 30/h, comment 60/h, reaction 300/h, message 600/h)
// with ~20 % headroom. A load test that trips its own per-account limiter measures the limiter.
const BUDGET_PACING = { posts: 144, comments: 72, reactions: 15, messaging: 7.2 };
// Smoke runs for 30 s, so budget pacing would mean one write per scenario. These spend a small, known
// slice of the hourly budget per run (about 3 posts, 6 comments, 10 reactions, 15 messages per account).
const SMOKE_PACING = { posts: 10, comments: 5, reactions: 3, messaging: 2 };

const PROFILES = {
  smoke: {
    httpVus: 5, // one VU per HTTP scenario
    wsVus: 1,
    duration: '30s',
    wsHoldSeconds: 20,
    pacing: SMOKE_PACING,
    thresholds: { p95: 500, p99: 1500, failed: 0.01, checks: 0.99 },
  },
  s1: {
    httpVus: 1000,
    wsVus: 250,
    ramp: '5m',
    hold: '15m',
    rampDown: '2m',
    wsHoldSeconds: 300,
    pacing: BUDGET_PACING,
    thresholds: { p95: 300, p99: 1000, failed: 0.001, checks: 0.999 },
  },
  s2: {
    httpVus: 10000,
    wsVus: 2500,
    ramp: '10m',
    hold: '20m',
    rampDown: '3m',
    wsHoldSeconds: 300,
    pacing: BUDGET_PACING,
    thresholds: { p95: 500, p99: 1500, failed: 0.005, checks: 0.995 },
  },
  s3: {
    httpVus: 100000,
    wsVus: 25000,
    ramp: '15m',
    hold: '30m',
    rampDown: '5m',
    wsHoldSeconds: 300,
    pacing: BUDGET_PACING,
    thresholds: { p95: 800, p99: 2000, failed: 0.01, checks: 0.99 },
  },
};

export function profile() {
  const p = PROFILES[config.profile];
  if (!p) {
    throw new Error(
      `Unknown LOAD_PROFILE '${config.profile}'. Use one of: ${Object.keys(PROFILES).join(', ')}`,
    );
  }
  return p;
}

export function pacingFor(name) {
  const override = __ENV[`LOAD_PACING_${name.toUpperCase()}`];
  if (override !== undefined && override !== '') return Number(override);
  return profile().pacing[name] || 0;
}

export function wsHoldSeconds() {
  return config.wsHoldSeconds !== undefined ? config.wsHoldSeconds : profile().wsHoldSeconds;
}

function selected(defaults) {
  const wanted = config.scenarios
    ? config.scenarios
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : defaults;
  for (const name of wanted) {
    if (!ALL_SCENARIOS.includes(name)) {
      throw new Error(
        `Unknown scenario '${name}' in LOAD_SCENARIOS. Known: ${ALL_SCENARIOS.join(', ')}`,
      );
    }
  }
  return wanted.filter((name) => defaults.includes(name));
}

// HTTP VUs for one scenario. When a run selects a subset, the subset shares the whole HTTP budget in
// the same proportions, so `LOAD_SCENARIOS=feed LOAD_PROFILE=s1` really is 1 000 feed VUs.
function vusFor(name, names, p) {
  if (name === 'realtime') return Math.max(1, config.wsVus !== undefined ? config.wsVus : p.wsVus);
  const total = config.vus !== undefined ? config.vus : p.httpVus;
  if (config.profile === 'smoke' && config.vus === undefined) return 1;
  const httpNames = names.filter((n) => n !== 'realtime');
  const share = httpNames.reduce((sum, n) => sum + MIX[n], 0);
  return Math.max(1, Math.round((total * MIX[name]) / share));
}

function stages(p, target) {
  return [
    { duration: config.ramp || p.ramp, target },
    { duration: config.hold || p.hold, target },
    { duration: config.rampDown || p.rampDown, target: 0 },
  ];
}

function secondsOf(duration) {
  const match = /^(\d+(?:\.\d+)?)(ms|s|m|h)$/.exec(duration);
  if (!match) throw new Error(`Unsupported duration '${duration}' (use e.g. 30s, 5m, 1h)`);
  const n = Number(match[1]);
  return { ms: n / 1000, s: n, m: n * 60, h: n * 3600 }[match[2]];
}

function scenarioFor(name, names, p) {
  const vus = vusFor(name, names, p);
  const tags = { flow: name, profile: config.profile, env: config.envName };
  const isWrite = name in BUDGET_PACING;

  if (config.profile === 'smoke') {
    return {
      executor: 'constant-vus',
      exec: name,
      vus,
      duration: config.duration || p.duration,
      gracefulStop: name === 'realtime' ? `${wsHoldSeconds() + 10}s` : '10s',
      tags,
    };
  }

  if (isWrite && config.writeExecutor === 'arrival') {
    // Same average write rate the paced VUs would produce, as an open model: iterations start on
    // schedule whether or not earlier ones have finished, so a slow API shows up as dropped_iterations
    // instead of silently lowering the offered load.
    const total = secondsOf(config.ramp || p.ramp) + secondsOf(config.hold || p.hold);
    return {
      executor: 'constant-arrival-rate',
      exec: name,
      rate: Math.max(1, Math.round((vus * 60) / pacingFor(name))),
      timeUnit: '1m',
      duration: `${Math.round(total)}s`,
      // Every VU allocated up front, so iterations spread over all `vus` accounts rather than piling
      // onto the first few and exhausting their per-account budgets.
      preAllocatedVUs: vus,
      maxVUs: vus,
      gracefulStop: '30s',
      tags,
    };
  }

  return {
    executor: 'ramping-vus',
    exec: name,
    startVUs: 0,
    stages: stages(p, vus),
    gracefulRampDown: name === 'realtime' ? `${wsHoldSeconds() + 10}s` : '30s',
    gracefulStop: name === 'realtime' ? `${wsHoldSeconds() + 10}s` : '30s',
    tags,
  };
}

function thresholdsFor(names, p) {
  const t = p.thresholds;
  const httpNames = names.filter((n) => n !== 'realtime');
  const thresholds = {
    checks: [`rate>${t.checks}`],
  };
  if (httpNames.length) {
    // `phase:main` is set on every request the scenarios make (lib/http.js, lib/accounts.js) and not on
    // setup()'s health probe, so a cold first request does not count against the run.
    thresholds['http_req_duration{phase:main}'] = [`p(95)<${t.p95}`, `p(99)<${t.p99}`];
    thresholds['http_req_failed{phase:main}'] = [`rate<${t.failed}`];
    for (const name of httpNames) {
      thresholds[`http_req_duration{flow:${name}}`] = [`p(95)<${t.p95}`];
      thresholds[`http_req_failed{flow:${name}}`] = [`rate<${t.failed}`];
    }
  }
  if (names.includes('realtime')) {
    Object.assign(thresholds, {
      ws_connecting: ['p(95)<1000'],
      nexora_ws_auth_ok: [`rate>${t.checks}`],
      nexora_ws_auth_ready: ['p(95)<1000', 'p(99)<3000'],
      nexora_ws_sub_ok: [`rate>${t.checks}`],
      nexora_ws_pong_ok: [`rate>${t.checks}`],
      nexora_ws_pong_rtt: [`p(95)<${t.p95}`],
      nexora_ws_session_ok: [`rate>${t.checks}`],
    });
    if (config.wsSendMessage) {
      thresholds.nexora_ws_msg_echo_ok = [`rate>${t.checks}`];
      thresholds.nexora_ws_msg_echo = [`p(95)<${Math.max(1000, t.p99)}`];
    }
  }
  return thresholds;
}

// Total VUs the run can reach, used to decide whether each VU owns its account (lib/accounts.js).
export function plannedVus(names) {
  const p = profile();
  return names.reduce((sum, name) => sum + vusFor(name, names, p), 0);
}

export function buildOptions(defaultScenarios) {
  const p = profile();
  const names = selected(defaultScenarios);
  if (!names.length) throw new Error('No scenarios selected');
  const scenarios = {};
  for (const name of names) scenarios[name] = scenarioFor(name, names, p);
  return {
    scenarios,
    thresholds: thresholdsFor(names, p),
    summaryTrendStats: ['avg', 'min', 'med', 'max', 'p(90)', 'p(95)', 'p(99)'],
    // Keep the per-URL tag bounded: every request sets an explicit `name` tag, so ids in the path
    // never become distinct time series.
    tags: { profile: config.profile, env: config.envName },
    // The setup() summary line is informative, not a test step.
    setupTimeout: '60s',
  };
}

export function selectedScenarios(defaultScenarios) {
  return selected(defaultScenarios);
}

export function budgetPacing() {
  return BUDGET_PACING;
}
