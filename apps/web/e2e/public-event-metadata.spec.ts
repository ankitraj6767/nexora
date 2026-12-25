import { expect, test } from '@playwright/test';
import { API_URL, createVerifiedAccount, signIn } from './helpers/account';
import { apiAs } from './helpers/api';
import { tokenFor, userIdFor } from './helpers/graph';

test('public event SEO never discloses metadata to a signed-in viewer blocked by the host', async ({
  page,
}) => {
  test.skip(
    Boolean(process.env.PLAYWRIGHT_BASE_URL) ||
      !['localhost', '127.0.0.1', '[::1]'].includes(new URL(API_URL).hostname),
    'Uses only disposable local API accounts',
  );
  test.slow();
  const host = await createVerifiedAccount('metahost');
  const reader = await createVerifiedAccount('metareader');
  const hostToken = await tokenFor(host);
  const readerToken = await tokenFor(reader);
  const readerId = await userIdFor(readerToken);
  const title = 'Public event title ' + host.handle;
  const description = 'Metadata description witness ' + host.handle;
  const joinUrl = 'https://meet.example.test/withheld-join-' + host.handle;
  const event = await apiAs<{ id: string }>(hostToken, 'POST', '/api/v1/events', {
    title,
    description,
    visibility: 'PUBLIC',
    online: true,
    onlineUrl: joinUrl,
    startsAt: new Date(Date.now() + 48 * 3600000).toISOString(),
    timezone: 'UTC',
  });
  const path = '/e/' + event.id;
  await page.goto(path);
  await expect(page.getByRole('heading', { name: title, exact: true, level: 1 })).toBeVisible();
  const metaDescriptions = () =>
    page
      .locator(
        'meta[name="description"],meta[property="og:description"],meta[name="twitter:description"]',
      )
      .evaluateAll((items) => items.map((item) => item.getAttribute('content') ?? ''));
  await expect
    .poll(
      async () => (await metaDescriptions()).filter((value) => value.includes(description)).length,
    )
    .toBeGreaterThan(0);
  expect((await metaDescriptions()).every((value) => !value.includes(joinUrl))).toBe(true);

  await signIn(page, reader);
  await page.goto(path);
  await expect(page.getByRole('heading', { name: title, exact: true, level: 1 })).toBeVisible();
  await expect
    .poll(
      async () => (await metaDescriptions()).filter((value) => value.includes(description)).length,
    )
    .toBeGreaterThan(0);
  await apiAs(hostToken, 'POST', '/api/v1/graph/blocks/' + readerId);
  await expect(apiAs(readerToken, 'GET', '/api/v1/events/' + event.id)).rejects.toThrow('404');
  const denied = await page.goto(path);
  await expect(page.getByRole('heading', { name: 'Page not found', exact: true })).toBeVisible();
  expect(denied).toBeTruthy();
  // Inspect original delivered document as well as the reconstructed DOM, including hidden
  // streaming payloads and all metadata, rather than asserting only visible body text.
  const raw = await denied!.text();
  for (const sentinel of [title, description, joinUrl]) {
    expect(raw).not.toContain(sentinel);
    expect(await page.content()).not.toContain(sentinel);
  }
});
