import { test, expect } from '@playwright/test';
import { createVerifiedAccount, signIn } from './helpers/account';
import { befriend, tokenFor } from './helpers/graph';
import { apiAs } from './helpers/api';
import { gradientPng } from './helpers/png';

/**
 * Accessibility settings, onboarding, story viewers, the image viewer and the inbox filter.
 */
test.describe('accessibility settings', () => {
  test('reduce motion, text size and contrast are applied server-side and survive a reload', async ({
    page,
  }) => {
    const account = await createVerifiedAccount('e2ea11y');
    await signIn(page, account);
    await page.goto('/settings');
    await page.getByRole('link', { name: /^Accessibility/ }).click();
    await expect(
      page.locator('main#main').getByRole('heading', { level: 1, name: 'Accessibility' }),
    ).toBeVisible();

    const html = page.locator('html');
    const main = page.locator('main#main');
    for (const [key, value, attribute, cookie] of [
      ['motion', 'reduce', 'data-motion', 'nx_motion'],
      ['textSize', 'larger', 'data-text-size', 'nx_text'],
      ['contrast', 'more', 'data-contrast', 'nx_contrast'],
    ] as const) {
      const choice = main.locator(`input[name="${key}"][value="${value}"]`);
      await expect(choice).toBeEnabled();
      await choice.click();
      await expect(choice).toBeChecked();
      await expect(choice).toBeEnabled(); // actual acknowledgement retired the in-flight choice
      await expect(html).toHaveAttribute(attribute, value);
      expect((await page.context().cookies()).find((c) => c.name === cookie)?.value).toBe(value);
    }

    // Server-rendered: the attributes are in the first byte of HTML after a reload.
    await page.reload();
    await expect(html).toHaveAttribute('data-motion', 'reduce');
    await expect(html).toHaveAttribute('data-text-size', 'larger');
    await expect(html).toHaveAttribute('data-contrast', 'more');
    const size = await main
      .getByRole('heading', { level: 1 })
      .evaluate((element) => parseFloat(getComputedStyle(element).fontSize));
    expect(size).toBeGreaterThan(20);

    // Back to the device default removes the cookie and attribute rather than storing "system".
    const systemMotion = main.locator('input[name="motion"][value="system"]');
    await expect(systemMotion).toBeEnabled();
    await systemMotion.click();
    await expect(systemMotion).toBeChecked();
    await expect(systemMotion).toBeEnabled();
    expect((await page.context().cookies()).some((c) => c.name === 'nx_motion')).toBe(false);
    await page.reload();
    await expect(html).not.toHaveAttribute('data-motion', /./);
    await expect(systemMotion).toBeChecked();
  });

  test('a delayed setting cannot lock other groups and an unconfirmed choice is reconciled by reload', async ({
    page,
  }) => {
    const account = await createVerifiedAccount('e2ea11y');
    await signIn(page, account);
    await page.goto('/settings/accessibility');
    const html = page.locator('html');
    let textAcknowledged!: (status: number) => void;
    const textSave = new Promise<number>((resolve) => {
      textAcknowledged = resolve;
    });
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const saves: { key: string; value: string }[] = [];
    await page.route('**/api/accessibility', async (route) => {
      const choice = route.request().postDataJSON() as { key: string; value: string };
      saves.push(choice);
      if (choice.key === 'motion') {
        // The browser loses this mutation acknowledgement; do not retry automatically.
        await route.abort();
      } else if (choice.key === 'textSize') {
        const response = await route.fetch({ maxRetries: 0 });
        textAcknowledged(response.status());
        await held;
        await route.fulfill({ response });
      } else {
        await route.continue();
      }
    });
    try {
      // Stay with the real hydrated native input and one actual choice, not a retry.
      const larger = page.locator('main#main').getByLabel(/^Larger/);
      await expect(larger).toBeEnabled();
      await larger.click();
      await expect(html).toHaveAttribute('data-text-size', 'larger');
      expect(await textSave).toBe(204);
      await expect(page.locator('main#main').getByLabel(/^Larger/)).toBeDisabled();

      const contrastAck = page.waitForResponse(
        (response) =>
          response.url().endsWith('/api/accessibility') &&
          (response.request().postDataJSON() as { key?: string } | null)?.key === 'contrast',
      );
      await page
        .locator('main#main')
        .getByLabel(/^Increase contrast/)
        .click();
      expect((await contrastAck).status()).toBe(204);
      await expect(html).toHaveAttribute('data-contrast', 'more');
      await expect(page.locator('main#main').getByLabel(/^Larger/)).toBeDisabled();
    } finally {
      release();
    }

    await expect(page.locator('main#main').getByLabel(/^Larger/)).toBeEnabled();
    expect((await page.context().cookies()).find((c) => c.name === 'nx_text')?.value).toBe(
      'larger',
    );
    expect((await page.context().cookies()).find((c) => c.name === 'nx_contrast')?.value).toBe(
      'more',
    );
    // This request is deliberately aborted, so the controlled radio can roll back before
    // Playwright observes it checked. Assert the alert, unchanged setting and exact POST below.
    const motion = page.locator('main#main').getByLabel(/^Always reduce motion/);
    await expect(motion).toBeEnabled();
    await motion.click();
    await expect(
      page
        .locator('main#main')
        .getByRole('alert')
        .filter({ hasText: 'We could not confirm that choice.' }),
    ).toBeVisible();
    await expect(html).not.toHaveAttribute('data-motion', /./);
    await expect(motion).toBeDisabled();
    await expect(page.locator('main#main').getByLabel(/^Larger/)).toBeEnabled();
    await expect(page.locator('main#main').getByLabel(/^Increase contrast/)).toBeEnabled();
    await expect(html).toHaveAttribute('data-text-size', 'larger');
    await expect(html).toHaveAttribute('data-contrast', 'more');
    await Promise.all([
      page.waitForEvent('load'),
      page
        .locator('main#main')
        .getByRole('button', { name: 'Reload accessibility settings' })
        .click(),
    ]);
    await expect(html).toHaveAttribute('data-text-size', 'larger');
    await expect(html).toHaveAttribute('data-contrast', 'more');
    await expect(html).not.toHaveAttribute('data-motion', /./);
    expect(saves).toEqual([
      { key: 'textSize', value: 'larger' },
      { key: 'contrast', value: 'more' },
      { key: 'motion', value: 'reduce' },
    ]);
  });
});

test.describe('onboarding', () => {
  test('every step shows progress and can be skipped through to the end', async ({ page }) => {
    test.slow();
    const account = await createVerifiedAccount('e2eonb');
    await signIn(page, account);
    // Ten steps (ONBOARDING_STEPS): welcome, languages, profile, photo, interests, people, communities,
    // privacy, notifications, done.
    await page.goto('/onboarding/photo');
    // Streaming Suspense staging buffers can repeat a label outside the actual app main.
    const currentStep = page.locator('main#main');
    async function assertProgress(step: number) {
      const label = `Step ${step} of 10`;
      const progress = currentStep.getByText(label, { exact: true });
      await expect(progress).toHaveCount(1);
      await expect(progress).toBeVisible();
      await expect(page.getByText(label, { exact: true }).filter({ visible: true })).toHaveCount(1);
    }
    await assertProgress(4);
    await expect(currentStep.getByRole('button', { name: /add profile photo/i })).toBeVisible();
    await currentStep.getByRole('button', { name: 'Skip for now' }).click();
    await expect(page).toHaveURL(/\/onboarding\/interests$/);
    await currentStep.getByRole('button', { name: 'Skip for now' }).click();
    await expect(page).toHaveURL(/\/onboarding\/people$/);
    await currentStep.getByRole('button', { name: 'Skip', exact: true }).click();
    await expect(page).toHaveURL(/\/onboarding\/communities$/);
    await assertProgress(7);
    await currentStep.getByRole('button', { name: 'Skip for now' }).click();
    await expect(page).toHaveURL(/\/onboarding\/privacy$/);

    // The privacy step writes only what changes, through the real endpoint.
    await currentStep.getByLabel(/^Private/).check();
    await currentStep.getByRole('button', { name: 'Continue' }).click();
    await expect(page).toHaveURL(/\/onboarding\/notifications$/);
    const token = await tokenFor(account);
    const settings = await apiAs<{ settings: { key: string; value: string }[] }>(
      token,
      'GET',
      '/api/v1/privacy/settings',
    );
    expect(settings.settings.find((s) => s.key === 'privacy.profile.visibility')?.value).toBe(
      'FRIENDS',
    );

    await assertProgress(9);
    await currentStep.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(page).toHaveURL(/\/onboarding\/done$/);
    const guide = () =>
      apiAs<{ state: string; completedSteps: number[]; skippedSteps: number[] }>(
        token,
        'GET',
        '/api/v1/users/me/onboarding',
      );
    expect(await guide()).toMatchObject({
      state: 'IN_PROGRESS',
      completedSteps: [14, 15],
      skippedSteps: [6, 8, 12, 13],
    });
    await page.reload();
    expect((await guide()).state).toBe('IN_PROGRESS');
    await currentStep.getByRole('button', { name: 'Go to your feed', exact: true }).click();
    await expect(page).toHaveURL(/\/feed$/);
    expect((await guide()).state).toBe('COMPLETED');
  });
});

test.describe('stories, media and messages', () => {
  test("a story's author can see who viewed it", async ({ browser }) => {
    test.slow();
    const author = await createVerifiedAccount('e2estva');
    const viewer = await createVerifiedAccount('e2estvb');
    await befriend(author, viewer);
    const authorToken = await tokenFor(author);
    const viewerToken = await tokenFor(viewer);
    const story = await apiAs<{ id: string; authorId: string }>(
      authorToken,
      'POST',
      '/api/v1/stories',
      {
        kind: 'TEXT',
        textBody: `Story ${Date.now()}`,
        audience: 'FRIENDS',
      },
    );
    await apiAs(viewerToken, 'POST', `/api/v1/stories/${story.id}/views`, { completed: true });

    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await signIn(page, author);
      await page.goto(`/stories/${story.authorId}`);
      // The native watch aggregate includes past watches, while the private list is a
      // current authorized projection; do not infer one from the other.
      const selected = await apiAs<{ id: string; authorId: string; viewCount: number }>(
        authorToken,
        'GET',
        `/api/v1/stories/${story.id}`,
      );
      expect(selected).toMatchObject({ id: story.id, authorId: story.authorId, viewCount: 1 });
      await page.locator('main#main').getByRole('button', { name: 'Viewers', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: 'Who viewed this story' });
      await expect(dialog.getByRole('listitem')).toHaveCount(1);
      await expect(
        dialog.getByRole('link', { name: new RegExp(viewer.displayName) }),
      ).toBeVisible();
      await expect(dialog.getByText(/Watched to the end/)).toBeVisible();
    } finally {
      await context.close();
    }
  });

  test('a post photo opens in a keyboard-operable viewer that closes on Escape', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const account = await createVerifiedAccount('e2elbx');
    await signIn(page, account);
    await page.locator('#composer-photos').setInputFiles([
      { name: 'a.png', mimeType: 'image/png', buffer: gradientPng(640, 480) },
      { name: 'b.png', mimeType: 'image/png', buffer: gradientPng(480, 640) },
    ]);
    await expect(page.getByRole('button', { name: 'Post', exact: true })).toBeEnabled({
      timeout: 30_000,
    });
    await page.getByLabel('Description of photo 1', { exact: true }).fill('First gradient');
    await page.getByLabel('Description of photo 2', { exact: true }).fill('Second gradient');
    await page.getByPlaceholder("What's happening?").fill(`Two photos ${Date.now()}`);
    await page.getByRole('button', { name: 'Post', exact: true }).click();
    await expect(page.getByRole('list', { name: 'Attached photos' })).toHaveCount(0, {
      timeout: 15_000,
    });

    const opener = page.getByRole('button', { name: 'Open image 1 of 2' });
    await expect(async () => {
      await page.reload();
      await expect(opener.first()).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: 60_000 });
    await opener.first().click();
    const viewer = page.getByRole('dialog', { name: 'Image viewer' });
    await expect(viewer.getByRole('img', { name: 'First gradient' })).toBeVisible();
    await expect(viewer.getByRole('button', { name: 'Close image viewer' })).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(viewer.getByRole('img', { name: 'Second gradient' })).toBeVisible();
    await expect(viewer.getByText('2 of 2')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(viewer).toBeHidden();
    await expect(opener.first()).toBeFocused();
  });

  test('the inbox filters conversations by name on the client', async ({ page }) => {
    test.slow();
    const alice = await createVerifiedAccount('e2efla');
    const bob = await createVerifiedAccount('e2eflb');
    await befriend(alice, bob);
    const aliceToken = await tokenFor(alice);
    const bobMe = await apiAs<{ userId: string }>(await tokenFor(bob), 'GET', '/api/v1/users/me');
    await apiAs(aliceToken, 'POST', '/api/v1/conversations/direct', { userId: bobMe.userId });

    await signIn(page, alice);
    await page.goto('/messages');
    const inbox = page.getByRole('main');
    const filter = inbox.getByRole('searchbox', { name: 'Filter conversations', exact: true });
    await filter.fill(bob.handle);
    await expect(inbox.getByRole('link', { name: new RegExp(bob.displayName) })).toHaveCount(1);
    await filter.fill('zzzz-no-such-person');
    await expect(inbox.getByText(/No conversations match/)).toBeVisible();
  });
});
