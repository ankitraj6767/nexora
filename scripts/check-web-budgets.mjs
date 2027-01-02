#!/usr/bin/env node
/**
 * Bundle budgets for the Next.js apps, read from `next build`'s own manifests.
 *
 * Why this exists
 * ---------------
 * First-load JavaScript is the cost every visitor pays before a page is interactive, and on the
 * first market's median phone and network it is the number that decides whether the feed feels
 * instant or broken. It only ever grows by small steps — one convenience dependency, one component
 * imported into a layout instead of a page — and no single pull request looks guilty. A budget turns
 * the step that crosses the line into a red build with the route and the size in the message.
 *
 * What it measures
 * ----------------
 * For every App Router page in `.next/app-build-manifest.json`, the first-load set is the page's own
 * entry plus every layout on its path (`/layout`, `/(group)/layout`, `/feed/layout`, …) — the same
 * set the browser fetches on a hard navigation. Each file is counted once and measured gzipped,
 * because that is what crosses the network. Shared JS is `build-manifest.json#rootMainFiles`; CSS is
 * the union of every stylesheet any page loads.
 *
 * Nothing here runs `next build`. CI builds first, then runs this over the output.
 *
 * Usage
 * -----
 *   node scripts/check-web-budgets.mjs                        # every app in the budgets file
 *   node scripts/check-web-budgets.mjs --app admin            # one app
 *   node scripts/check-web-budgets.mjs --app web --dir /tmp/web-next
 *   node scripts/check-web-budgets.mjs --budgets other.json
 *   node scripts/check-web-budgets.mjs --self-test            # proves the parser on a fixture
 *
 * Exit status: 0 within budget, 1 over budget, 2 usage or input error (a missing manifest is an
 * input error, never a pass — a check that passes because there was nothing to check is the failure
 * this repository keeps finding).
 */
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_BUDGETS = join(REPO_ROOT, 'scripts', 'web-budgets.json');

class InputError extends Error {}

// ------------------------------------------------------------------------------------------ parsing

function readJson(path) {
  if (!existsSync(path)) {
    throw new InputError(`missing ${path} — run \`next build\` for this app first`);
  }
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new InputError(`${path} is not valid JSON: ${error.message}`);
  }
}

/** Every layout key that wraps a page key: "/(auth)/login/page" → "/layout", "/(auth)/layout", … */
export function layoutsFor(pageKey) {
  const segments = pageKey
    .replace(/\/page$/, '')
    .split('/')
    .filter(Boolean);
  const layouts = ['/layout'];
  for (let i = 1; i <= segments.length; i += 1) {
    layouts.push(`/${segments.slice(0, i).join('/')}/layout`);
  }
  return layouts;
}

/** The URL a page key serves: route groups and the /page suffix removed. */
export function routeFor(pageKey) {
  const path = pageKey
    .replace(/\/page$/, '')
    .split('/')
    .filter((s) => s && !(s.startsWith('(') && s.endsWith(')')))
    .join('/');
  return `/${path}`;
}

/**
 * Reads one app's build output into { shared, css, routes: [{ route, pageKey, js }] }, sizes in
 * gzipped bytes. Pure apart from the file reads, so the self-test exercises exactly this.
 */
export function measure(nextDir) {
  const appManifest = readJson(join(nextDir, 'app-build-manifest.json'));
  const buildManifest = readJson(join(nextDir, 'build-manifest.json'));
  const pages = appManifest.pages;
  if (!pages || typeof pages !== 'object') {
    throw new InputError(`${nextDir}/app-build-manifest.json has no "pages" object`);
  }

  const sizeCache = new Map();
  const gz = (file) => {
    if (!sizeCache.has(file)) {
      const path = join(nextDir, file);
      if (!existsSync(path)) {
        throw new InputError(`manifest lists ${file}, which is not in ${nextDir}`);
      }
      sizeCache.set(file, gzipSync(readFileSync(path)).length);
    }
    return sizeCache.get(file);
  };
  const sum = (files) => [...files].reduce((total, f) => total + gz(f), 0);

  const shared = new Set((buildManifest.rootMainFiles ?? []).filter((f) => f.endsWith('.js')));
  const css = new Set();
  const routes = [];

  for (const pageKey of Object.keys(pages).sort()) {
    for (const f of pages[pageKey]) if (f.endsWith('.css')) css.add(f);
    // Route handlers (route.ts) and Next's own entries are not pages a browser loads.
    if (!pageKey.endsWith('/page')) continue;
    // Next emits bootstrap scripts from the build manifest independently of route/layout entries.
    // A route-specific bootstrap list replaces the default list (as in getRequiredScripts).
    const bootstrap =
      buildManifest.rootMainFilesTree?.[pageKey] ?? buildManifest.rootMainFiles ?? [];
    const files = new Set(bootstrap.filter((f) => f.endsWith('.js')));
    for (const key of [...layoutsFor(pageKey), pageKey]) {
      for (const f of pages[key] ?? []) if (f.endsWith('.js')) files.add(f);
    }
    routes.push({ route: routeFor(pageKey), pageKey, js: sum(files) });
  }

  if (routes.length === 0) {
    throw new InputError(`${nextDir}/app-build-manifest.json lists no pages`);
  }
  return { shared: sum(shared), css: sum(css), routes };
}

// ------------------------------------------------------------------------------------------ checking

const kb = (bytes) => Math.round((bytes / 1024) * 10) / 10;

/** A production CLI app budget must explicitly define every ceiling. */
function validateBudget(app, budget) {
  const validLimit = (value) => typeof value === 'number' && Number.isFinite(value) && value > 0;
  if (!budget || typeof budget !== 'object' || Array.isArray(budget)) {
    throw new InputError(`invalid budget for ${app}`);
  }
  for (const key of ['maxSharedJsKb', 'maxTotalCssKb', 'maxRouteFirstLoadJsKb']) {
    if (!validLimit(budget[key]))
      throw new InputError(`${app}.${key} must be a finite positive number`);
  }
  if (budget.routes !== undefined) {
    if (!budget.routes || typeof budget.routes !== 'object' || Array.isArray(budget.routes)) {
      throw new InputError(`${app}.routes must be an object`);
    }
    for (const [route, limit] of Object.entries(budget.routes)) {
      if (!validLimit(limit))
        throw new InputError(`${app}.routes[${route}] must be a finite positive number`);
    }
  }
}

/** Compares one app's measurements with its budget. Returns rows and the list of breaches. */
export function check(measured, budget) {
  const rows = [];
  const breaches = [];
  const add = (subject, bytes, limitKb) => {
    const ok = limitKb === undefined || bytes <= limitKb * 1024;
    rows.push({ subject, kb: kb(bytes), limitKb, ok });
    if (!ok) breaches.push(`${subject}: ${bytes} gzip bytes exceeds ${limitKb} KiB budget`);
  };

  add('shared JS (rootMainFiles)', measured.shared, budget.maxSharedJsKb);
  add('CSS (all pages)', measured.css, budget.maxTotalCssKb);
  for (const r of measured.routes) {
    add(`${r.route} first-load JS`, r.js, budget.routes?.[r.route] ?? budget.maxRouteFirstLoadJsKb);
  }
  // A per-route override naming a route that no longer exists is stale configuration: it silently
  // stops protecting whatever the route was renamed to.
  for (const route of Object.keys(budget.routes ?? {})) {
    if (!measured.routes.some((r) => r.route === route)) {
      breaches.push(`budget names ${route}, which the build does not contain`);
    }
  }
  return { rows, breaches };
}

function report(app, rows) {
  const lines = [`\n${app}`];
  for (const r of rows) {
    const limit = r.limitKb === undefined ? '—' : `${r.limitKb} kB`;
    lines.push(
      `  ${r.ok ? '✓' : '✗'} ${r.subject.padEnd(48)} ${String(r.kb).padStart(8)} kB  / ${limit}`,
    );
  }
  console.log(lines.join('\n'));

  if (process.env.GITHUB_STEP_SUMMARY) {
    const md = [
      `### Web budgets: ${app}`,
      '',
      '| | Subject | gzip kB | Budget kB |',
      '|---|---|---:|---:|',
      ...rows.map(
        (r) => `| ${r.ok ? '✅' : '❌'} | \`${r.subject}\` | ${r.kb} | ${r.limitKb ?? '—'} |`,
      ),
      '',
    ];
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${md.join('\n')}\n`);
  }
}

// ------------------------------------------------------------------------------------------ self-test

/**
 * Builds a fixture shaped exactly like Next 15's output — the manifest keys and file layout were
 * copied from a real `next build` of apps/admin — then asserts the parser's arithmetic, the route
 * mapping, a pass, a fail, a stale override, and a missing manifest.
 */
function selfTest() {
  const dir = mkdtempSync(join(tmpdir(), 'nexora-budgets-'));
  const failures = [];
  const expect = (label, condition) => {
    console.log(`  ${condition ? '✓' : '✗'} ${label}`);
    if (!condition) failures.push(label);
  };

  try {
    // Incompressible-ish content of known raw size; the assertions use measured gzip sizes, so the
    // exact compression ratio does not matter — only that each file is counted once.
    const write = (rel, bytes) => {
      const path = join(dir, rel);
      mkdirSync(dirname(path), { recursive: true });
      let s = '';
      let x = bytes;
      while (s.length < bytes) {
        x = (x * 1103515245 + 12345) % 2147483648;
        s += x.toString(36);
      }
      writeFileSync(path, s.slice(0, bytes));
    };
    const files = {
      'static/chunks/webpack-aaa.js': 4000,
      'static/chunks/main-app-bbb.js': 20000,
      'static/chunks/root-only-bootstrap.js': 6000,
      'static/chunks/feed-only-bootstrap.js': 5000,
      'static/chunks/app/layout-ccc.js': 3000,
      'static/chunks/app/(auth)/layout-ddd.js': 2000,
      'static/chunks/app/(auth)/login/page-eee.js': 10000,
      'static/chunks/app/feed/page-fff.js': 30000,
      'static/css/site-ggg.css': 6000,
    };
    for (const [rel, bytes] of Object.entries(files)) write(rel, bytes);
    const root = ['static/chunks/webpack-aaa.js', 'static/chunks/main-app-bbb.js'];
    writeFileSync(
      join(dir, 'build-manifest.json'),
      JSON.stringify({
        polyfillFiles: [],
        rootMainFiles: [...root, 'static/chunks/root-only-bootstrap.js'],
        rootMainFilesTree: {
          '/feed/page': [root[0], 'static/chunks/feed-only-bootstrap.js'],
        },
        pages: { '/_app': [] },
      }),
    );
    writeFileSync(
      join(dir, 'app-build-manifest.json'),
      JSON.stringify({
        pages: {
          '/layout': [...root, 'static/css/site-ggg.css', 'static/chunks/app/layout-ccc.js'],
          '/(auth)/layout': [...root, 'static/chunks/app/(auth)/layout-ddd.js'],
          '/(auth)/login/page': [...root, 'static/chunks/app/(auth)/login/page-eee.js'],
          '/feed/page': [...root, 'static/chunks/app/feed/page-fff.js'],
          '/api/health/route': [...root],
        },
      }),
    );

    const g = (rel) => gzipSync(readFileSync(join(dir, rel))).length;
    const bundledRoot = g(root[0]) + g(root[1]);
    const shared = bundledRoot + g('static/chunks/root-only-bootstrap.js');
    const layout = g('static/chunks/app/layout-ccc.js');

    const m = measure(dir);
    expect('route groups are dropped from the URL', routeFor('/(auth)/login/page') === '/login');
    expect('the root page maps to /', routeFor('/page') === '/');
    expect('route handlers are not counted as pages', m.routes.length === 2);
    expect('shared JS is rootMainFiles, gzipped', m.shared === shared);
    expect('CSS is collected from every entry', m.css === g('static/css/site-ggg.css'));
    const login = m.routes.find((r) => r.route === '/login');
    expect(
      '/login = shared + root layout + group layout + page, each counted once',
      login?.js ===
        shared +
          layout +
          g('static/chunks/app/(auth)/layout-ddd.js') +
          g('static/chunks/app/(auth)/login/page-eee.js'),
    );
    const feed = m.routes.find((r) => r.route === '/feed');
    expect(
      '/feed uses its specific bootstrap, not the default-only chunk or the (auth) layout',
      feed?.js ===
        bundledRoot +
          layout +
          g('static/chunks/app/feed/page-fff.js') +
          g('static/chunks/feed-only-bootstrap.js'),
    );

    const validBudget = {
      maxSharedJsKb: 1000,
      maxTotalCssKb: 1000,
      maxRouteFirstLoadJsKb: 1000,
    };
    validateBudget('fixture', validBudget);
    validateBudget('fixture', { ...validBudget, routes: { '/feed': 1 } });
    const rejectsBudget = (budget) => {
      try {
        validateBudget('fixture', budget);
        return false;
      } catch (error) {
        return error instanceof InputError;
      }
    };
    for (const key of Object.keys(validBudget)) {
      for (const value of [undefined, null, '1000', 0, -1, Infinity, NaN]) {
        expect(
          `invalid ${key}: ${String(value)} is rejected`,
          rejectsBudget({ ...validBudget, [key]: value }),
        );
      }
    }
    expect('empty app budget is rejected', rejectsBudget({}));
    expect(
      'malformed overrides are rejected',
      [null, [], 'none'].every((routes) => rejectsBudget({ ...validBudget, routes })),
    );
    expect(
      'invalid route override is rejected',
      [null, '1', 0, -1, Infinity, NaN].every((limit) =>
        rejectsBudget({ ...validBudget, routes: { '/feed': limit } }),
      ),
    );

    const generous = check(m, validBudget);
    expect('a generous budget passes', generous.breaches.length === 0);

    const tight = check(m, {
      maxRouteFirstLoadJsKb: 1000,
      routes: { '/feed': kb(feed.js) - 1 },
    });
    expect(
      'a per-route override below the measured size fails, naming the route',
      tight.breaches.length === 1 && tight.breaches[0].startsWith('/feed first-load JS'),
    );

    const boundary = (bytes) => check({ shared: bytes, css: 0, routes: [] }, { maxSharedJsKb: 1 });
    expect('the exact byte limit passes', boundary(1024).breaches.length === 0);
    expect(
      'one byte above the limit fails even if display rounds down',
      boundary(1025).breaches.length === 1,
    );

    const stale = check(m, { routes: { '/gone': 100 } });
    expect(
      'an override for a route that no longer exists fails',
      stale.breaches.some((b) => b.includes('/gone')),
    );

    let missing = false;
    try {
      measure(join(dir, 'does-not-exist'));
    } catch (error) {
      missing = error instanceof InputError;
    }
    expect('a missing build is an input error, not a pass', missing);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  if (failures.length > 0) {
    console.error(`\nself-test failed: ${failures.length} assertion(s)`);
    process.exit(1);
  }
  console.log('\nself-test passed');
}

// ------------------------------------------------------------------------------------------ main

function parseArgs(argv) {
  const args = {
    budgets: DEFAULT_BUDGETS,
    app: undefined,
    dir: undefined,
    selfTest: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--self-test') args.selfTest = true;
    else if (a === '--budgets') args.budgets = resolve(argv[++i] ?? '');
    else if (a === '--app') args.app = argv[++i];
    else if (a === '--dir') args.dir = resolve(argv[++i] ?? '');
    else throw new InputError(`unknown argument: ${a}`);
  }
  if (args.dir && !args.app) throw new InputError('--dir needs --app');
  return args;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.selfTest) {
    selfTest();
    return;
  }

  const config = readJson(args.budgets);
  const apps = args.app ? [args.app] : Object.keys(config.apps ?? {});
  if (apps.length === 0) throw new InputError(`${args.budgets} defines no apps`);

  const breaches = [];
  for (const app of apps) {
    const budget = config.apps?.[app];
    if (!budget) throw new InputError(`${args.budgets} has no budget for ${app}`);
    validateBudget(app, budget);
    const dir = args.dir ?? join(REPO_ROOT, 'apps', app, '.next');
    const { rows, breaches: appBreaches } = check(measure(dir), budget);
    report(app, rows);
    breaches.push(...appBreaches.map((b) => `${app}: ${b}`));
  }

  if (breaches.length > 0) {
    console.error(`\n${breaches.length} budget breach(es):`);
    for (const b of breaches) {
      console.error(`  ${b}`);
      if (process.env.GITHUB_ACTIONS) console.log(`::error title=web budget::${b}`);
    }
    console.error(
      '\nShrink the route, or raise its budget in scripts/web-budgets.json with a reason.',
    );
    process.exit(1);
  }
  console.log('\nevery route is within budget');
}

try {
  main();
} catch (error) {
  if (error instanceof InputError) {
    console.error(`check-web-budgets: ${error.message}`);
    process.exit(2);
  }
  throw error;
}
