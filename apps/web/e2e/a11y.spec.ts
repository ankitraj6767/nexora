import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { createVerifiedAccount } from './helpers/account';
import { tokenFor } from './helpers/graph';
import { apiAs } from './helpers/api';

/**
 * axe-core over the pages an anonymous visitor lands on, against the production build and the real API.
 *
 * <h2>What fails the build</h2>
 * Violations axe rates `serious` or `critical` under the WCAG 2.0/2.1 A and AA rule sets. `minor` and
 * `moderate` findings are printed but do not fail: they are mostly best-practice rules whose fix is a
 * judgement call, and a gate that fires on judgement calls gets muted rather than obeyed.
 *
 * <h2>What it does not prove</h2>
 * axe settles machine-checkable rules only: names, roles, contrast of rendered text, landmark structure.
 * It says nothing about whether a screen-reader user can complete a flow, which still needs a manual pass
 * with real assistive technology (see TESTING.md). `accessibility.spec.ts` covers the keyboard behaviour
 * axe cannot see (skip link, focus rings, autofocus).
 */

const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];
const BLOCKING = new Set(['serious', 'critical']);

async function expectNoBlockingViolations(page: Page, label: string): Promise<void> {
  const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();

  const blocking = results.violations.filter((violation) => BLOCKING.has(violation.impact ?? ''));
  const advisory = results.violations.filter((violation) => !BLOCKING.has(violation.impact ?? ''));

  if (advisory.length > 0) {
    console.log(
      `[a11y] ${label}: ${advisory.length} non-blocking finding(s): ${advisory
        .map((violation) => `${violation.id} (${violation.impact ?? 'unrated'})`)
        .join(', ')}`,
    );
  }

  // The message names the rule, its impact and the first few offending selectors, so a red run says what
  // to fix without anybody having to open the trace.
  const summary = blocking
    .map(
      (violation) =>
        `${violation.id} [${violation.impact}] ${violation.help}\n    ${violation.nodes
          .slice(0, 5)
          .map((node) => node.target.join(' '))
          .join('\n    ')}`,
    )
    .join('\n');
  expect(blocking, `${label} has serious/critical axe violations:\n${summary}`).toEqual([]);
}

test.describe('axe: public pages', () => {
  test('landing', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expectNoBlockingViolations(page, '/');
  });

  test('login', async ({ page }) => {
    await page.goto('/login');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expectNoBlockingViolations(page, '/login');
  });

  test('register', async ({ page }) => {
    await page.goto('/register');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expectNoBlockingViolations(page, '/register');
  });

  test('a public post, signed out', async ({ page }) => {
    test.slow();
    const author = await createVerifiedAccount('e2eaxe');
    const token = await tokenFor(author);
    const body = `Axe probe ${Date.now()}`;
    const post = await apiAs<{ id: string }>(token, 'POST', '/api/v1/posts', {
      body,
      audience: 'PUBLIC',
    });

    await page.goto(`/p/${post.id}`);
    await expect(page.getByText(body)).toBeVisible();
    await expectNoBlockingViolations(page, '/p/[postId]');
  });

  test('transparency', async ({ page }) => {
    await page.goto('/transparency');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expectNoBlockingViolations(page, '/transparency');
  });
});
