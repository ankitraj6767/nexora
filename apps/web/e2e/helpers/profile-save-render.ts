import { writeFileSync } from 'node:fs';
import type { Page, TestInfo } from '@playwright/test';

/** Runs in the synthetic test document. Reports flags only, never DOM text or input values. */
export function installProfileSaveObserver() {
  const getForm = () => document.getElementById('displayName')?.closest('form');
  const starter = getForm();
  if (!starter) return null;

  let observedReplacement = false;
  let observedStarterMissing = false;
  let observedReceipt = false;
  let observedSubmitBusy = false;

  const sample = () => {
    const form = getForm();
    const button = form?.querySelector<HTMLButtonElement>('button[type="submit"]');
    const receipt = form?.querySelector('p[aria-live="polite"].text-success');
    const receiptVisible =
      !!receipt &&
      receipt.getClientRects().length > 0 &&
      getComputedStyle(receipt).visibility === 'visible';
    observedReplacement ||= !!form && form !== starter;
    observedStarterMissing ||= !starter.isConnected;
    observedReceipt ||= receiptVisible;
    observedSubmitBusy ||= button?.disabled === true;
    return {
      sameForm: form === starter,
      observedReplacement,
      observedStarterMissing,
      receiptVisible,
      observedReceipt,
      submitIdle: button?.disabled === false,
      observedSubmitBusy,
    };
  };

  // The form itself might be replaced, so observe the stable document. Skip text and unrelated attributes.
  const observer = new MutationObserver(sample);
  observer.observe(document.body, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ['disabled', 'hidden', 'class', 'style'],
  });

  return { sample, disconnect: () => observer.disconnect() };
}

export async function observeProfileSaveRender(page: Page) {
  const url = URL.canParse(page.url()) ? new URL(page.url()) : undefined;
  if (
    process.env.PLAYWRIGHT_BASE_URL ||
    url?.protocol !== 'http:' ||
    !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  ) {
    return { finish: async () => {} };
  }

  const handle = await page.evaluateHandle(installProfileSaveObserver).catch(() => undefined);

  return {
    async finish(failed: boolean, testInfo: TestInfo) {
      try {
        if (failed) {
          const flags = await handle
            ?.evaluate((value) => value?.sample() ?? null)
            .catch(() => null);
          writeFileSync(
            testInfo.outputPath('profile-save-render.json'),
            JSON.stringify({ schema: 1, retry: testInfo.retry, available: !!flags, ...flags }) +
              '\n',
            { mode: 0o600 },
          );
        }
      } catch {
        // This auxiliary evidence cannot change or replace the assertion result.
      } finally {
        await handle?.evaluate((value) => value?.disconnect()).catch(() => {});
        await handle?.dispose().catch(() => {});
      }
    },
  };
}
