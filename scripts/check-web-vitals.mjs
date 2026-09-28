#!/usr/bin/env node
/**
 * Lab Core Web Vitals for `apps/web`, measured with the `web-vitals` library in a real Chromium.
 *
 * Why this exists
 * ---------------
 * `check-web-budgets.mjs` caps the bytes a route ships. Bytes are a cause; what a visitor feels is the
 * effect — how long until the main content paints (LCP), whether it jumps while loading (CLS), and whether
 * the main thread is free to answer a tap (TBT, and INP where an interaction registers). A route can stay
 * under its byte budget and still regress all three (a blocking effect, an image without dimensions, a font
 * swap). This script measures those, against a production server, and fails when a page is over budget.
 *
 * What it measures
 * ----------------
 * For each page in `scripts/web-budgets.json#vitals.pages`, `runs` cold loads, each in a fresh browser
 * context (empty cache, no cookies: the anonymous first visit, which is what a shared link produces):
 *
 *   - LCP, CLS, FCP: `web-vitals` (`onLCP`/`onCLS`/`onFCP`, `reportAllChanges`), injected before any page
 *     script so its observers see the whole load.
 *   - TBT (proxy): the sum of `longtask` time over 50 ms from FCP to the end of the settle window. Lab TBT
 *     runs to time-to-interactive; the settle window (`settleMs` after `load`) stands in for it.
 *   - INP (proxy): one real click on the page's first `<h1>` after it settles, read through `onINP` with a
 *     16 ms threshold. A click too quick to produce an event-timing entry reports no INP, shown as `<16`.
 *     One click on static content measures main-thread availability, not a real handler's cost.
 *
 * The median of the runs is compared with the page's budget (page overrides on top of `defaults`). The
 * device profile and CPU slowdown come from the same file, so a budget and the conditions it was calibrated
 * under are always changed together.
 *
 * Prerequisites
 * -------------
 * A running production server (`pnpm --filter @nexora/web build && pnpm --filter @nexora/web start`), backed
 * by the API. Playwright's Chromium must be installed (`pnpm --filter @nexora/web exec playwright install
 * chromium`). The public-post page needs a post id: `--post-id`, or the newest post from the API's anonymous
 * `GET /api/v1/posts/public` — none there is an input error, never a skipped check.
 *
 * Usage
 * -----
 *   node scripts/check-web-vitals.mjs                                   # http://localhost:3100
 *   node scripts/check-web-vitals.mjs --base-url http://localhost:3000
 *   node scripts/check-web-vitals.mjs --post-id 0190…  --runs 5
 *   node scripts/check-web-vitals.mjs --page landing                    # one page
 *   node scripts/check-web-vitals.mjs --budgets other.json
 *
 * Env: WEB_VITALS_BASE_URL, NEXORA_API_URL (default http://localhost:8080), WEB_VITALS_POST_ID.
 *
 * Exit status: 0 within budget, 1 over budget, 2 usage, input or environment error (server down, no post,
 * a page that did not render).
 */
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_BUDGETS = join(REPO_ROOT, 'scripts', 'web-budgets.json');
// Playwright and web-vitals are devDependencies of apps/web; resolve them from there.
const webRequire = createRequire(join(REPO_ROOT, 'apps', 'web', 'package.json'));

class InputError extends Error {}

const METRICS = [
  { key: 'lcpMs', label: 'LCP', unit: 'ms' },
  { key: 'cls', label: 'CLS', unit: '' },
  { key: 'tbtMs', label: 'TBT', unit: 'ms' },
  { key: 'inpMs', label: 'INP', unit: 'ms' },
];

// ------------------------------------------------------------------------------------------ config

function parseArgs(argv) {
  const args = {
    budgets: DEFAULT_BUDGETS,
    baseUrl: process.env.WEB_VITALS_BASE_URL ?? 'http://localhost:3100',
    apiUrl: process.env.NEXORA_API_URL ?? 'http://localhost:8080',
    postId: process.env.WEB_VITALS_POST_ID,
    runs: undefined,
    page: undefined,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const value = () => {
      const next = argv[++i];
      if (next === undefined) throw new InputError(`${a} needs a value`);
      return next;
    };
    if (a === '--budgets') args.budgets = resolve(value());
    else if (a === '--base-url') args.baseUrl = value();
    else if (a === '--api-url') args.apiUrl = value();
    else if (a === '--post-id') args.postId = value();
    else if (a === '--runs') args.runs = Number.parseInt(value(), 10);
    else if (a === '--page') args.page = value();
    else throw new InputError(`unknown argument: ${a}`);
  }
  if (args.runs !== undefined && !(args.runs >= 1)) throw new InputError('--runs must be >= 1');
  args.baseUrl = args.baseUrl.replace(/\/+$/, '');
  return args;
}

function readConfig(path) {
  if (!existsSync(path)) throw new InputError(`missing ${path}`);
  let json;
  try {
    json = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new InputError(`${path} is not valid JSON: ${error.message}`);
  }
  const vitals = json.vitals;
  if (!vitals || typeof vitals !== 'object')
    throw new InputError(`${path} has no "vitals" section`);
  if (!vitals.pages || Object.keys(vitals.pages).length === 0) {
    throw new InputError(`${path}#vitals defines no pages`);
  }
  for (const [name, page] of Object.entries(vitals.pages)) {
    if (typeof page.path !== 'string' || !page.path.startsWith('/')) {
      throw new InputError(`${path}#vitals.pages.${name}.path must be an absolute path`);
    }
  }
  return vitals;
}

function budgetFor(vitals, pageName) {
  const merged = { ...(vitals.defaults ?? {}), ...(vitals.pages[pageName].budget ?? {}) };
  for (const { key } of METRICS) {
    if (typeof merged[key] !== 'number') {
      throw new InputError(`no ${key} budget for page "${pageName}" (set vitals.defaults.${key})`);
    }
  }
  return merged;
}

// ------------------------------------------------------------------------------------------ inputs

async function newestPublicPostId(apiUrl) {
  let response;
  try {
    response = await fetch(`${apiUrl}/api/v1/posts/public?limit=1`, {
      headers: { 'X-Nexora-Platform': 'web', 'X-Nexora-App-Version': '0.1.0' },
      signal: AbortSignal.timeout(10_000),
    });
  } catch (error) {
    throw new InputError(
      `cannot reach the API at ${apiUrl} to find a public post: ${error.message}`,
    );
  }
  if (!response.ok) {
    throw new InputError(`GET /api/v1/posts/public answered ${response.status}`);
  }
  const posts = await response.json();
  const id = Array.isArray(posts) ? posts[0]?.id : undefined;
  if (!id) {
    throw new InputError(
      'the API has no public post to measure; pass --post-id or create one (the web e2e suite does)',
    );
  }
  return id;
}

function webVitalsSource() {
  // The IIFE build sets `window.webVitals`; it sits next to the CJS entry that `require` resolves.
  const entry = webRequire.resolve('web-vitals');
  const iife = join(dirname(entry), 'web-vitals.iife.js');
  if (!existsSync(iife)) throw new InputError(`web-vitals IIFE build not found at ${iife}`);
  return readFileSync(iife, 'utf8');
}

/** Runs in the page before any of its scripts. Collects web-vitals and long tasks on `window`. */
const COLLECTOR = `
(() => {
  const store = { longTasks: [] };
  Object.defineProperty(window, '__nxVitals', { value: store });
  const opts = { reportAllChanges: true };
  webVitals.onLCP((m) => { store.lcp = m.value; }, opts);
  webVitals.onCLS((m) => { store.cls = m.value; }, opts);
  webVitals.onFCP((m) => { store.fcp = m.value; }, opts);
  webVitals.onINP((m) => { store.inp = m.value; }, { reportAllChanges: true, durationThreshold: 16 });
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        store.longTasks.push({ start: entry.startTime, duration: entry.duration });
      }
    }).observe({ type: 'longtask', buffered: true });
  } catch {
    store.longTaskUnsupported = true;
  }
})();
`;

// ------------------------------------------------------------------------------------------ measure

async function measureOnce(browser, contextOptions, vitals, url, source) {
  const context = await browser.newContext(contextOptions);
  try {
    await context.addInitScript({ content: `${source}\n${COLLECTOR}` });
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: vitals.cpuSlowdown ?? 1 });

    const response = await page.goto(url, { waitUntil: 'load', timeout: 60_000 });
    if (!response || !response.ok()) {
      throw new InputError(`${url} answered ${response?.status() ?? 'nothing'}`);
    }
    await page.waitForTimeout(vitals.settleMs ?? 3000);

    const beforeClick = await page.evaluate(() => {
      const store = window.__nxVitals;
      const fcp = store.fcp ?? 0;
      const tbt = store.longTasks
        .filter((task) => task.start + task.duration > fcp)
        .reduce((sum, task) => sum + Math.max(0, task.duration - 50), 0);
      return {
        lcp: store.lcp,
        cls: store.cls ?? 0,
        fcp: store.fcp,
        tbt,
        noLongTasks: store.longTaskUnsupported,
      };
    });
    if (beforeClick.lcp === undefined) {
      throw new InputError(
        `${url}: no LCP candidate was reported — did the page render any content?`,
      );
    }

    // The INP proxy: one click on non-interactive content, then let the event timing entry arrive.
    const heading = page.locator('h1').first();
    let inp = null;
    if ((await heading.count()) > 0) {
      const before = page.url();
      await heading.click({ timeout: 5000 });
      await page.waitForTimeout(500);
      if (page.url() === before) {
        inp = await page.evaluate(() => window.__nxVitals.inp ?? 0);
      }
    }

    return {
      lcpMs: beforeClick.lcp,
      cls: beforeClick.cls,
      tbtMs: beforeClick.tbt,
      inpMs: inp,
      fcpMs: beforeClick.fcp,
    };
  } finally {
    await context.close();
  }
}

function median(values) {
  const present = values.filter((value) => typeof value === 'number');
  if (present.length === 0) return null;
  const sorted = [...present].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function format(key, value) {
  if (value === null || value === undefined) return key === 'inpMs' ? '<16' : 'n/a';
  return key === 'cls' ? value.toFixed(3) : `${Math.round(value)}`;
}

// ------------------------------------------------------------------------------------------ main

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const vitals = readConfig(args.budgets);
  const runs = args.runs ?? vitals.runs ?? 3;

  const pageNames = args.page ? [args.page] : Object.keys(vitals.pages);
  for (const name of pageNames) {
    if (!vitals.pages[name]) throw new InputError(`${args.budgets}#vitals has no page "${name}"`);
  }

  // Fail early and clearly when the server is not there, rather than as a navigation timeout.
  try {
    await fetch(args.baseUrl, { signal: AbortSignal.timeout(10_000) });
  } catch (error) {
    throw new InputError(
      `no server at ${args.baseUrl} (${error.message}); start \`next start\` first`,
    );
  }

  const needsPost = pageNames.some((name) => vitals.pages[name].path.includes('{postId}'));
  const postId = needsPost ? (args.postId ?? (await newestPublicPostId(args.apiUrl))) : undefined;

  const { chromium, devices } = webRequire('@playwright/test');
  const device = vitals.device ? devices[vitals.device] : undefined;
  if (vitals.device && !device)
    throw new InputError(`unknown Playwright device "${vitals.device}"`);
  const contextOptions = device ? { ...device } : {};

  const source = webVitalsSource();
  const browser = await chromium.launch();
  const rows = [];
  const breaches = [];
  try {
    for (const name of pageNames) {
      const path = vitals.pages[name].path.replace('{postId}', encodeURIComponent(postId ?? ''));
      const url = `${args.baseUrl}${path}`;
      const budget = budgetFor(vitals, name);
      const samples = [];
      for (let run = 0; run < runs; run += 1) {
        samples.push(await measureOnce(browser, contextOptions, vitals, url, source));
      }
      const result = {};
      for (const { key } of METRICS) result[key] = median(samples.map((sample) => sample[key]));
      result.fcpMs = median(samples.map((sample) => sample.fcpMs));

      for (const { key, label, unit } of METRICS) {
        const value = result[key];
        // An INP that never registered is under the 16 ms threshold, hence within any budget.
        if (value !== null && value > budget[key]) {
          breaches.push(
            `${name} (${path}): ${label} ${format(key, value)}${unit} > budget ${budget[key]}${unit}`,
          );
        }
      }
      rows.push({ name, path, result, budget });
    }
  } finally {
    await browser.close();
  }

  report(rows, { runs, device: vitals.device ?? 'default viewport', cpu: vitals.cpuSlowdown ?? 1 });

  if (breaches.length > 0) {
    console.error(`\n${breaches.length} web-vitals budget breach(es):`);
    for (const b of breaches) {
      console.error(`  ${b}`);
      if (process.env.GITHUB_ACTIONS) console.log(`::error title=web vitals::${b}`);
    }
    console.error(
      '\nFix the regression, or recalibrate scripts/web-budgets.json#vitals with a reason.',
    );
    process.exit(1);
  }
  console.log('\nevery page is within its web-vitals budget');
}

function report(rows, conditions) {
  const header = `web vitals — median of ${conditions.runs} cold load(s), ${conditions.device}, CPU ×${conditions.cpu}`;
  const lines = [header, ''];
  const table = [
    '| page | path | FCP ms | LCP ms | CLS | TBT ms | INP ms |',
    '| --- | --- | --: | --: | --: | --: | --: |',
  ];
  for (const { name, path, result, budget } of rows) {
    const cell = (key) => `${format(key, result[key])} / ${budget[key]}`;
    lines.push(
      `${name.padEnd(10)} ${path}\n    FCP ${format('fcpMs', result.fcpMs)}  LCP ${cell('lcpMs')}  CLS ${cell('cls')}  TBT ${cell('tbtMs')}  INP ${cell('inpMs')}`,
    );
    table.push(
      `| ${name} | \`${path}\` | ${format('fcpMs', result.fcpMs)} | ${cell('lcpMs')} | ${cell('cls')} | ${cell('tbtMs')} | ${cell('inpMs')} |`,
    );
  }
  console.log(lines.join('\n'));
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `### ${header}\n\nmeasured / budget\n\n${table.join('\n')}\n\n`,
    );
  }
}

try {
  await main();
} catch (error) {
  if (error instanceof InputError) {
    console.error(`check-web-vitals: ${error.message}`);
    process.exit(2);
  }
  console.error(error);
  process.exit(2);
}
