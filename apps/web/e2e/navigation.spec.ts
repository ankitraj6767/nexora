import { test, expect } from '@playwright/test';
import { createVerifiedAccount, signIn } from './helpers/account';

/**
 * The signed-in navigation after the IA pass (brief §42): primary destinations, a keyboard-operable "More"
 * disclosure, the desktop right rail, and a bottom bar that never makes the page wider than the viewport.
 */
test.describe('navigation', () => {
  test('primary destinations are one tap away and the rest are behind a keyboard-operable More', async ({
    page,
  }) => {
    test.slow();
    const account = await createVerifiedAccount('e2enav');
    await signIn(page, account);

    const main = page.getByRole('navigation', { name: 'Main' });
    for (const name of ['Home', 'Discover', 'Messages']) {
      await expect(main.getByRole('link', { name, exact: true })).toBeVisible();
    }

    // Keyboard only: focus the disclosure, open it with Enter, move with the arrow keys, close with Escape.
    const more = main.getByRole('button', { name: 'More' });
    await more.focus();
    await page.keyboard.press('Enter');
    await expect(more).toHaveAttribute('aria-expanded', 'true');
    const settings = main.getByRole('link', { name: 'Settings', exact: true });
    await expect(settings).toBeVisible();
    // ArrowDown moves focus into the list of links.
    await page.keyboard.press('ArrowDown');
    await expect(main.locator('ul[aria-label="More destinations"] a:focus')).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(more).toHaveAttribute('aria-expanded', 'false');
    await expect(more).toBeFocused();

    // And a secondary destination is reachable through it.
    await more.click();
    await settings.click();
    await expect(page).toHaveURL(/\/settings$/);
    await expect(page.getByRole('link', { name: /^Accessibility/ })).toBeVisible();

    // The page is never wider than the viewport, whatever the nav contains.
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(1);
  });

  test('the right rail appears only on wide screens and is labelled', async ({
    page,
    isMobile,
  }) => {
    test.slow();
    const account = await createVerifiedAccount('e2erail');
    await page.setViewportSize(
      isMobile ? { width: 412, height: 915 } : { width: 1440, height: 900 },
    );
    await signIn(page, account);
    const rail = page.getByRole('complementary', { name: 'Suggestions and trending' });
    if (isMobile) {
      await expect(rail).toBeHidden();
    } else {
      await expect(rail).toBeVisible();
      // Every module is independent; whatever it holds, the feed beside it rendered.
      await expect(page.getByPlaceholder("What's happening?")).toBeVisible();
    }
  });
});
