import { readFileSync } from 'node:fs';
import { PassThrough } from 'node:stream';
import { compileFunction } from 'node:vm';
import { createElement, Suspense, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToPipeableStream } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import { exactCount, shortDateTime } from '@/lib/format';
import type { MonetizationReadiness } from '@/lib/types';

type Page = typeof import('./page').default;
const phoneInstruction = 'Add and verify a phone number in the main app’s account settings.';
const unknown = 'We couldn’t confirm whether phone verification is available right now.';
const unavailable = 'Phone verification isn’t available on this deployment.';
const metaPath = '/api/v1/meta/config';
const readinessPath = '/api/v1/creators/me/monetization-readiness';

const readiness: MonetizationReadiness = {
  ready: false,
  available: false,
  checks: [
    { key: 'VERIFIED_PHONE', status: 'NOT_MET', required: true },
    { key: 'VERIFIED_EMAIL', status: 'NOT_MET', required: true },
  ],
  evaluatedAt: '2026-12-01T00:00:00Z',
};

// Run the existing async route and real React markup without mounting Next or making a provider call.
const { outputText } = ts.transpileModule(
  readFileSync(new URL('./page.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'page.tsx',
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  },
);
const load = compileFunction(outputText, ['exports', 'require']) as (
  exports: { default: Page },
  require: (specifier: string) => unknown,
) => void;

function fixtureRoute(config: () => Promise<unknown>, account: MonetizationReadiness | null) {
  const api = vi.fn(config);
  const apiOrForbidden = vi.fn().mockResolvedValue(account);
  const exports = {} as { default: Page };
  const dependencies: Record<string, unknown> = {
    react: { Suspense },
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    '@/lib/api': { api, apiOrForbidden },
    '@/lib/format': { exactCount, shortDateTime },
    '@/components/ui': {
      PageHeader: ({ title, description }: { title: ReactNode; description: ReactNode }) =>
        createElement(Fragment, null, title, description),
      AccessNotice: ({ what }: { what: string }) =>
        createElement('p', null, `Access denied: ${what}`),
    },
  };
  load(exports, (specifier) => {
    if (!(specifier in dependencies)) throw new Error(`Unexpected route dependency: ${specifier}`);
    return dependencies[specifier];
  });
  return { page: exports.default(), api, apiOrForbidden };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function streamMarkup(node: ReactNode, flushShell = false) {
  const out = new PassThrough();
  const chunks: Buffer[] = [];
  out.on('data', (chunk: Buffer) => chunks.push(chunk));
  const snapshot = () => Buffer.concat(chunks).toString('utf8');
  const { resolve: shellReady, promise: shell } = deferred<void>();
  const { resolve: complete, reject: failed, promise: html } = deferred<string>();
  out.once('end', () => complete(snapshot()));
  out.once('error', failed);
  const stream = renderToPipeableStream(node, {
    onShellReady() {
      if (flushShell) stream.pipe(out);
      shellReady();
    },
    onAllReady() {
      if (!flushShell) stream.pipe(out);
    },
    onShellError: failed,
    onError: failed,
  });
  return { shell, html, snapshot };
}

async function fixture(
  config: unknown,
  account: MonetizationReadiness | null = readiness,
  fail = false,
) {
  const { page, api, apiOrForbidden } = fixtureRoute(
    () =>
      fail ? Promise.reject(new Error('synthetic config unavailable')) : Promise.resolve(config),
    account,
  );
  return { html: await streamMarkup(await page).html, api, apiOrForbidden };
}

it('keeps an unmet verification check and unrelated checklist, but no dead-end instruction when off', async () => {
  const { html, api, apiOrForbidden } = await fixture({ capabilities: { phoneSignIn: false } });
  expect(apiOrForbidden).toHaveBeenCalledExactlyOnceWith(readinessPath);
  expect(api).toHaveBeenCalledExactlyOnceWith(metaPath, { anonymous: true });
  expect(html).toContain(unavailable);
  expect(html).not.toContain(phoneInstruction);
  expect(html).toContain('2 required checks are not met yet.');
  expect(html).toContain('Add and verify an email address');
  expect(html).toContain('Monetization is not available yet');
});

it('preserves the existing instruction only for explicit boolean availability', async () => {
  const { html, api } = await fixture({ capabilities: { phoneSignIn: true } });
  expect(api).toHaveBeenCalledExactlyOnceWith(metaPath, { anonymous: true });
  expect(html).toContain(phoneInstruction);
  expect(html).not.toContain(unavailable);
  expect(html).not.toContain(unknown);
});

it.each([null, {}, { capabilities: { phoneSignIn: 'true' } }, { capabilities: {} }])(
  'fails closed without treating absent or malformed metadata as disabled (%j)',
  async (value) => {
    const { html } = await fixture(value);
    expect(html).toContain(unknown);
    expect(html).not.toContain(phoneInstruction);
    expect(html).not.toContain(unavailable);
    expect(html).toContain('Add and verify an email address');
  },
);

it('keeps the unrelated checklist when the metadata request fails', async () => {
  const { html } = await fixture(null, readiness, true);
  expect(html).toContain(unknown);
  expect(html).toContain('Add and verify an email address');
  expect(html).not.toContain(phoneInstruction);
});

it('keeps existing verified status without a metadata read or new verification prompt', async () => {
  const { html, api } = await fixture(
    { capabilities: { phoneSignIn: false } },
    {
      ...readiness,
      ready: true,
      checks: [{ key: 'VERIFIED_PHONE', status: 'MET', required: true }],
    },
  );
  expect(api).not.toHaveBeenCalled();
  expect(html).toContain('Your account meets every required check.');
  expect(html).not.toContain(phoneInstruction);
  expect(html).not.toContain(unavailable);
  expect(html).not.toContain(unknown);
});

it('does not request capability metadata when the existing readiness read is refused', async () => {
  const { html, api } = await fixture({ capabilities: { phoneSignIn: true } }, null);
  expect(api).not.toHaveBeenCalled();
  expect(html).toContain('Access denied: the monetization checklist');
});

it('streams the authorized checklist and neutral row before an optional 200 response body finishes', async () => {
  const { resolve: started, promise: readStarted } = deferred<void>();
  const { resolve: deliver, promise: finishBody } = deferred<void>();
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      await finishBody;
      controller.enqueue(new TextEncoder().encode('{"capabilities":{"phoneSignIn":true}}'));
      controller.close();
    },
  });
  const response = new Response(body, { headers: { 'content-type': 'application/json' } });
  const { page, api } = fixtureRoute(async () => {
    started();
    // Match the exact app's successful read: response headers can exist while text is pending.
    const text = await response.text();
    return JSON.parse(text) as unknown;
  }, readiness);

  try {
    await readStarted;
    // An event-loop turn is not a timeout: no network bytes can arrive before deliver below.
    const shellNode = await Promise.race([
      page,
      new Promise<null>((resolve) => setImmediate(() => resolve(null))),
    ]);
    if (shellNode === null) throw new Error('optional response body blocked the whole checklist');
    const render = streamMarkup(shellNode, true);
    await render.shell;
    await new Promise<void>((resolve) => setImmediate(resolve));
    const before = render.snapshot();
    expect(api).toHaveBeenCalledExactlyOnceWith(metaPath, { anonymous: true });
    expect(before).toContain('Monetization is not available yet');
    expect(before).toContain('2 required checks are not met yet.');
    expect(before).toContain('Add and verify an email address');
    expect(before).toContain(unknown);
    expect(before).not.toContain(phoneInstruction);
    deliver();
    expect(await render.html).toContain(phoneInstruction);
  } finally {
    deliver();
    await page;
  }
});
