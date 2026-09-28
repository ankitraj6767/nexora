import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { test, expect, type Page } from '@playwright/test';

/**
 * axe-core over the console's sign-in page, the one screen every member of staff sees before anything else.
 *
 * Same gate as `apps/web/e2e/a11y.spec.ts`: WCAG 2.0/2.1 A and AA rules, and only `serious` or `critical`
 * violations fail. It is a machine check of names, roles, contrast and landmarks, not an accessibility
 * audit; the signed-in console screens still need a manual pass with assistive technology.
 *
 * <h2>Where `@axe-core/playwright` comes from</h2>
 * The pinned devDependency is declared by `apps/web` only, and pnpm does not let this package resolve
 * another package's dependencies. So it is loaded from `apps/web` explicitly, with the few result fields
 * used here typed locally. Once `apps/admin/package.json` declares the same exact version, this becomes a
 * plain `import AxeBuilder from '@axe-core/playwright'`.
 */

interface AxeViolation {
  id: string;
  impact?: string | null;
  help: string;
  nodes: { target: unknown[] }[];
}

interface AxeBuilderLike {
  withTags(tags: string[]): AxeBuilderLike;
  analyze(): Promise<{ violations: AxeViolation[] }>;
}

const webRequire = createRequire(resolve(__dirname, '../../web/package.json'));
const { AxeBuilder } = webRequire('@axe-core/playwright') as {
  AxeBuilder: new (options: { page: Page }) => AxeBuilderLike;
};

const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];
const BLOCKING = new Set(['serious', 'critical']);

test.describe('axe: console sign-in', () => {
  test('the login page has no serious or critical violations', async ({ page }) => {
    await page.goto('/login');
    await expect(page.getByLabel('Email or username', { exact: true })).toBeVisible();

    const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
    const blocking = results.violations.filter((violation) => BLOCKING.has(violation.impact ?? ''));
    const summary = blocking
      .map(
        (violation) =>
          `${violation.id} [${violation.impact}] ${violation.help}\n    ${violation.nodes
            .slice(0, 5)
            .map((node) => node.target.join(' '))
            .join('\n    ')}`,
      )
      .join('\n');
    expect(blocking, `/login has serious/critical axe violations:\n${summary}`).toEqual([]);
  });
});
