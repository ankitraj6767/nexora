import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, type Browser } from '@playwright/test';

const web = 'http://127.0.0.1:3212';
const fixture = 'http://127.0.0.1:8212/fixture';
const path = '/p/0191bedb-95c0-7000-8000-000000000001?sort=MOST_LIKED';
const publicFailure = 'We could not load the comments.';
const heldFailure = 'We couldn’t load the comments waiting for your review.';
const held = 'Held synthetic comment';
const published = 'Published synthetic comment';

async function viewer(browser: Browser, who: 'owner' | 'reader' | 'anonymous') {
  const context = await browser.newContext({
    baseURL: web,
    locale: 'en-US',
    serviceWorkers: 'block',
  });
  await context.route('**/*', (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const allowed =
      url.origin === web &&
      ['GET', 'HEAD'].includes(request.method()) &&
      (url.pathname + url.search === path || url.pathname.startsWith('/_next/static/'));
    return allowed ? route.continue() : route.abort();
  });
  await context.routeWebSocket('**/*', (socket) => socket.close());
  if (who !== 'anonymous') {
    await context.addCookies([
      { name: 'nx_at', value: 'fixture-' + who, url: web, httpOnly: true, sameSite: 'Lax' },
    ]);
  }
  return context;
}

test('the post page retries its selected sort and shows held recovery only to its owner', async ({
  browser,
  request,
}) => {
  const scratch = process.env.NEXORA_COMMENT_RECOVERY_SCRATCH;
  if (!scratch) {
    throw new Error('An isolated comment recovery scratch directory is required.');
  }
  const stage = (
    value:
      | 'fixture-reset'
      | 'owner-context'
      | 'owner-document'
      | 'owner-body'
      | 'owner-public-alert'
      | 'owner-held-alert'
      | 'owner-public-retry'
      | 'owner-held-retry'
      | 'owner-hidden-output'
      | 'owner-read-proof'
      | 'fixture-recovery'
      | 'retry-document'
      | 'restored-queue'
      | 'reader-render'
      | 'anonymous-render'
      | 'final-read-proof'
      | 'cleanup',
  ) => writeFileSync(join(scratch, 'stage'), value + '\n');
  stage('fixture-reset');
  const stopped = await request.post(fixture + '/fail');
  expect(stopped.ok()).toBe(true);
  const observed = async () =>
    (await (await request.get(fixture + '/observations')).json()) as {
      reads: { role: string; kind: string; exactSort: boolean }[];
      nonRead: number;
    };
  stage('owner-context');
  const owner = await viewer(browser, 'owner');
  try {
    const page = await owner.newPage();
    stage('owner-document');
    const ownerDocument = await page.goto(path);
    expect(ownerDocument?.status()).toBe(200);
    expect(ownerDocument?.url()).toBe(web + path);
    const listAlert = page.getByRole('alert').filter({ hasText: publicFailure });
    const heldAlert = page.getByRole('alert').filter({ hasText: heldFailure });
    const retry = listAlert.getByRole('link', { name: 'Try again', exact: true });
    stage('owner-body');
    await expect(
      page.getByText('Fictional public post for comment recovery', { exact: true }),
    ).toBeVisible();
    stage('owner-public-alert');
    await expect(listAlert).toBeVisible();
    stage('owner-held-alert');
    await expect(heldAlert).toBeVisible();
    stage('owner-public-retry');
    await expect(retry).toHaveAttribute('href', path);
    stage('owner-held-retry');
    await expect(heldAlert.getByRole('link', { name: 'Try again', exact: true })).toHaveAttribute(
      'href',
      path,
    );
    stage('owner-hidden-output');
    await expect(page.getByText(held, { exact: true })).toHaveCount(0);
    await expect(page.locator('#held-comments-heading')).toHaveCount(0);
    stage('owner-read-proof');
    const first = await observed();
    expect(first.reads).toHaveLength(2);
    expect(first.reads).toEqual(
      expect.arrayContaining([
        { role: 'owner', kind: 'public', exactSort: true },
        { role: 'owner', kind: 'held', exactSort: true },
      ]),
    );
    expect(first.nonRead).toBe(0);

    stage('fixture-recovery');
    expect((await request.post(fixture + '/recover')).ok()).toBe(true);
    stage('retry-document');
    // Retry is a plain anchor and must load a fresh document, not an RSC prefetch.
    const retryDocument = page.waitForResponse(
      (response) => response.request().isNavigationRequest() && response.url() === web + path,
    );
    await retry.click();
    expect((await retryDocument).status()).toBe(200);
    await expect(page).toHaveURL(web + path);
    stage('restored-queue');
    await expect(
      page
        .getByRole('navigation', { name: 'Sort comments' })
        .getByRole('link', { name: 'Most liked' }),
    ).toHaveAttribute('aria-current', 'true');
    await expect(page.getByText(published, { exact: true })).toBeVisible();
    await expect(page.getByText(held, { exact: true })).toBeVisible();
    await expect(listAlert).toHaveCount(0);
    await expect(heldAlert).toHaveCount(0);

    for (const role of ['reader', 'anonymous'] as const) {
      stage(role === 'reader' ? 'reader-render' : 'anonymous-render');
      const context = await viewer(browser, role);
      try {
        const other = await context.newPage();
        const otherDocument = await other.goto(path);
        expect(otherDocument?.status()).toBe(200);
        expect(otherDocument?.url()).toBe(web + path);
        await expect(other.getByText(published, { exact: true })).toBeVisible();
        await expect(other.getByText(held, { exact: true })).toHaveCount(0);
        await expect(other.getByText(heldFailure, { exact: true })).toHaveCount(0);
        await expect(other.locator('#held-comments-heading')).toHaveCount(0);
      } finally {
        await context.close();
      }
    }
    stage('final-read-proof');
    const final = await observed();
    expect(final.reads.filter((read) => read.kind === 'held').map((read) => read.role)).toEqual([
      'owner',
      'owner',
    ]);
    expect(final.reads.filter((read) => read.kind === 'public').map((read) => read.role)).toEqual([
      'owner',
      'owner',
      'reader',
      'anonymous',
    ]);
    expect(final.reads.every((read) => read.exactSort)).toBe(true);
    expect(final.nonRead).toBe(0);
    stage('cleanup');
  } finally {
    await owner.close();
  }
});
