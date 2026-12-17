import { writeFileSync } from 'node:fs';
import type { Page, Request, Response, TestInfo } from '@playwright/test';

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

/** Track terminal transport evidence without inspecting request/response bodies or recording identifiers. */
export function observeProfileActionTransport(page: Page, origin: string) {
  let action: Request | undefined;
  let multipleActions = false;
  let responseSeen = false;
  let flightResponseSeen = false;
  let successfulResponseSeen = false;
  let requestFinished = false;
  let requestFailed = false;

  const requested = (request: Request) => {
    const target = URL.canParse(request.url()) ? new URL(request.url()) : undefined;
    if (
      request.method() !== 'POST' ||
      target?.origin !== origin ||
      target.pathname !== '/settings/profile' ||
      !request.headers()['next-action']
    ) {
      return;
    }
    if (action) {
      multipleActions = true;
      return;
    }
    action = request;
  };

  const responded = (response: Response) => {
    if (!action || response.request() !== action) return;
    responseSeen = true;
    successfulResponseSeen = response.ok();
    flightResponseSeen =
      (response.headers()['content-type'] ?? '').split(';')[0]?.trim().toLowerCase() ===
      'text/x-component';
  };
  const finished = (request: Request) => {
    if (action && request === action) requestFinished = true;
  };
  const failed = (request: Request) => {
    if (action && request === action) requestFailed = true;
  };

  page.on('request', requested);
  page.on('response', responded);
  page.on('requestfinished', finished);
  page.on('requestfailed', failed);
  return {
    sample: () => ({
      actionRequestSeen: !!action,
      multipleActions,
      responseSeen,
      flightResponseSeen,
      requestFinished,
      requestFailed,
      terminalSuccessfulFlight:
        successfulResponseSeen &&
        flightResponseSeen &&
        !multipleActions &&
        requestFinished !== requestFailed,
    }),
    disconnect: () => {
      page.off('request', requested);
      page.off('response', responded);
      page.off('requestfinished', finished);
      page.off('requestfailed', failed);
    },
  };
}

/** Read only the same synthetic account's own profile in a separate document. */
async function readProfileAfterLostReceipt(
  page: Page,
  origin: string,
  expected: { handle: string; displayName: string },
) {
  if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/.test(expected.handle)) return null;
  const target = new URL(`/u/${expected.handle}`, origin);
  let readback: Page | undefined;
  try {
    readback = await page.context().newPage();
    const response = await readback.goto(target.href, {
      waitUntil: 'domcontentloaded',
      timeout: 2_500,
    });
    const request = response?.request();
    const status = response?.status() ?? null;
    const exactDocument =
      readback.url() === target.href &&
      request?.isNavigationRequest() === true &&
      request.resourceType() === 'document' &&
      request.redirectedFrom() === null;
    const expectedHeadingVisible =
      status === 200 &&
      exactDocument &&
      (await readback
        .getByRole('heading', { level: 1, name: expected.displayName, exact: true })
        .isVisible());
    return { status, exactDocument, expectedHeadingVisible };
  } catch {
    return null;
  } finally {
    await readback?.close().catch(() => {});
  }
}

export async function observeProfileSaveRender(
  page: Page,
  expected: { handle: string; displayName: string },
) {
  const url = URL.canParse(page.url()) ? new URL(page.url()) : undefined;
  if (
    process.env.PLAYWRIGHT_BASE_URL ||
    url?.protocol !== 'http:' ||
    !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  ) {
    return { finish: async () => {} };
  }

  const handle = await page.evaluateHandle(installProfileSaveObserver).catch(() => undefined);

  const transport = observeProfileActionTransport(page, url.origin);

  return {
    async finish(failed: boolean, testInfo: TestInfo) {
      try {
        if (failed) {
          const flags = await handle
            ?.evaluate((value) => value?.sample() ?? null)
            .catch(() => null);
          const transportFlags = transport.sample();
          const freshProfile =
            flags?.sameForm &&
            flags.observedSubmitBusy &&
            !flags.submitIdle &&
            !flags.observedReceipt &&
            transportFlags.terminalSuccessfulFlight
              ? await readProfileAfterLostReceipt(page, url.origin, expected)
              : null;
          writeFileSync(
            testInfo.outputPath('profile-save-render.json'),
            JSON.stringify({
              schema: 2,
              retry: testInfo.retry,
              available: !!flags,
              ...flags,
              transport: transportFlags,
              freshProfile,
            }) + '\n',
            { mode: 0o600 },
          );
        }
      } catch {
        // This auxiliary evidence cannot change or replace the assertion result.
      } finally {
        transport.disconnect();
        await handle?.evaluate((value) => value?.disconnect()).catch(() => {});
        await handle?.dispose().catch(() => {});
      }
    },
  };
}
