import { test, expect } from '@playwright/test';
import { createVerifiedAccount, signIn } from './helpers/account';
import { tokenFor } from './helpers/graph';
import { apiAs } from './helpers/api';
import { observePostEditOrdering } from './helpers/post-edit-ordering';
import { readFixtureRevision } from './helpers/post-edit-outcome';

/**
 * Editing a post from its page: `PATCH /posts/{postId}` with only the fields that changed.
 *
 * Checked against the server's `PostView` afterwards — body, `locationName`, `feeling` and `editedAt` — so a
 * dialog that closes without saving fails here.
 */
test.describe('post edit', () => {
  test('the author edits the text, adds a place and a feeling, and readers see "edited"', async ({
    page,
  }, testInfo) => {
    test.slow();
    const author = await createVerifiedAccount('e2eedit');
    const token = await tokenFor(author);
    const original = `Original words ${Date.now()}`;
    const post = await apiAs<{ id: string }>(token, 'POST', '/api/v1/posts', {
      body: original,
      audience: 'PUBLIC',
    });

    await signIn(page, author);
    await page.goto(`/p/${post.id}`);
    await page.getByRole('button', { name: 'Edit', exact: true }).click();

    const dialog = page.getByRole('dialog', { name: 'Edit post' });
    await expect(dialog).toBeVisible();
    // Nothing changed yet, so there is nothing to save.
    await expect(dialog.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();

    const revised = `Revised words ${Date.now()}`;
    await dialog.getByLabel('Post text').fill(revised);
    await dialog.getByLabel('Location').fill('Pune');
    await dialog.getByLabel('How are you feeling?').selectOption('GRATEFUL');
    const ordering = observePostEditOrdering(page);
    let readingPersistence = false;
    try {
      await dialog.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(dialog).toBeHidden({ timeout: 15_000 });
      ordering.dialogHidden();

      await expect(page.getByText(revised)).toBeVisible();
      ordering.revisedVisible();
      await expect(page.getByText(original)).toHaveCount(0);
      await expect(page.getByText(/feeling grateful · at Pune/)).toBeVisible();
      await expect(page.getByText(/^edited/)).toBeVisible();

      readingPersistence = true;
      const saved = await apiAs<{
        body: string;
        locationName?: string;
        feeling?: string;
        editedAt?: string;
      }>(token, 'GET', `/api/v1/posts/${post.id}`);
      expect(saved.body).toBe(revised);
      expect(saved.locationName).toBe('Pune');
      expect(saved.feeling).toBe('GRATEFUL');
      expect(saved.editedAt).toBeTruthy();
    } catch (error) {
      await ordering
        .captureFailedOutcome({
          original,
          revised,
          ...(readingPersistence
            ? {}
            : {
                readPersistence: () =>
                  readFixtureRevision(token, {
                    id: post.id,
                    body: revised,
                    locationName: 'Pune',
                    feeling: 'GRATEFUL',
                  }),
              }),
        })
        .catch(() => {});
      throw error;
    } finally {
      ordering.save(testInfo);
    }
  });

  test('clearing the place and feeling sends the clear flags, and Escape discards a draft', async ({
    page,
  }) => {
    test.slow();
    const author = await createVerifiedAccount('e2eeditclr');
    const token = await tokenFor(author);
    const post = await apiAs<{ id: string }>(token, 'POST', '/api/v1/posts', {
      body: `Clear me ${Date.now()}`,
      audience: 'PUBLIC',
      location: { name: 'Delhi' },
      feeling: 'HAPPY',
    });

    await signIn(page, author);
    await page.goto(`/p/${post.id}`);

    // A draft abandoned with Escape is not saved.
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    let dialog = page.getByRole('dialog', { name: 'Edit post' });
    await dialog.getByLabel('Post text').fill('Never saved');
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();

    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    dialog = page.getByRole('dialog', { name: 'Edit post' });
    await expect(dialog.getByLabel('Post text')).not.toHaveValue('Never saved');
    await dialog.getByLabel('Location').fill('');
    await dialog.getByLabel('How are you feeling?').selectOption('');
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(dialog).toBeHidden({ timeout: 15_000 });

    const saved = await apiAs<{ locationName?: string; feeling?: string }>(
      token,
      'GET',
      `/api/v1/posts/${post.id}`,
    );
    expect(saved.locationName).toBeUndefined();
    expect(saved.feeling).toBeUndefined();
  });

  test('somebody else sees no edit control', async ({ page }) => {
    const author = await createVerifiedAccount('e2eeditown');
    const reader = await createVerifiedAccount('e2eeditrd');
    const post = await apiAs<{ id: string }>(await tokenFor(author), 'POST', '/api/v1/posts', {
      body: `Not yours ${Date.now()}`,
      audience: 'PUBLIC',
    });
    await signIn(page, reader);
    await page.goto(`/p/${post.id}`);
    await expect(page.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0);
  });
});
