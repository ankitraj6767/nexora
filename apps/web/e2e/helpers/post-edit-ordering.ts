import { writeFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import type { Page, Request, Response, TestInfo } from '@playwright/test';

type OrderingObserver = {
  dialogHidden(): void;
  revisedVisible(): void;
  save(testInfo: TestInfo): void;
};

export function observePostEditOrdering(page: Page): OrderingObserver {
  const pageUrl = page.url();
  const target = URL.canParse(pageUrl) ? new URL(pageUrl) : undefined;
  if (
    process.env.PLAYWRIGHT_BASE_URL ||
    !target ||
    target.protocol !== 'http:' ||
    !['localhost', '127.0.0.1', '[::1]'].includes(target.hostname)
  ) {
    return { dialogHidden: () => {}, revisedVisible: () => {}, save: () => {} };
  }

  const targetOrigin = target.origin;
  const targetPath = target.pathname;

  // The route and header names are lookup-only. The report never includes URLs, bodies, headers,
  // failure strings, account/test identifiers or absolute timestamps.
  let action: Request | undefined;
  let refresh: Request | undefined;
  let actionAt = 0;
  let actionCount = 0;
  let refreshCount = 0;
  let actionStatus = 0;
  let refreshStatus = 0;
  let actionResponseMs = -1;
  let refreshStartMs = -1;
  let refreshResponseMs = -1;
  let actionFinishMs = -1;
  let refreshFinishMs = -1;
  let dialogHiddenMs = -1;
  let revisedVisibleMs = -1;
  let actionFailed = false;
  let refreshFailed = false;
  let actionFinishedAt = -1;
  let refreshStartedAt = -1;
  const elapsed = () => (action ? Math.round(performance.now() - actionAt) : -1);

  function onRequest(request: Request) {
    const requestUrl = request.url();
    if (!URL.canParse(requestUrl)) return;
    const url = new URL(requestUrl);
    if (url.origin !== targetOrigin || url.pathname !== targetPath) return;
    const method = request.method();
    const headers = request.headers();
    if (method === 'POST' && Object.hasOwn(headers, 'next-action')) {
      actionCount++;
      if (!action) {
        actionAt = performance.now();
        action = request;
      }
    } else if (
      action &&
      method === 'GET' &&
      Object.hasOwn(headers, 'rsc') &&
      !Object.hasOwn(headers, 'next-router-prefetch')
    ) {
      refreshCount++;
      if (!refresh) {
        refresh = request;
        refreshStartedAt = performance.now();
        refreshStartMs = Math.round(refreshStartedAt - actionAt);
      }
    }
  }

  function onResponse(response: Response) {
    if (response.request() === action) {
      actionStatus = response.status();
      actionResponseMs = elapsed();
    } else if (response.request() === refresh) {
      refreshStatus = response.status();
      refreshResponseMs = elapsed();
    }
  }

  function onFinished(request: Request) {
    if (request === action) {
      actionFinishedAt = performance.now();
      actionFinishMs = elapsed();
    } else if (request === refresh) {
      refreshFinishMs = elapsed();
    }
  }

  function onFailed(request: Request) {
    if (request === action) actionFailed = true;
    if (request === refresh) refreshFailed = true;
  }

  page.on('request', onRequest);
  page.on('response', onResponse);
  page.on('requestfinished', onFinished);
  page.on('requestfailed', onFailed);

  return {
    dialogHidden() {
      dialogHiddenMs = elapsed();
    },
    revisedVisible() {
      revisedVisibleMs = elapsed();
    },
    save(testInfo: TestInfo) {
      page.off('request', onRequest);
      page.off('response', onResponse);
      page.off('requestfinished', onFinished);
      page.off('requestfailed', onFailed);
      const overlapKnown = actionFinishedAt >= 0 && refreshStartedAt >= 0;
      try {
        // The existing CI test-results upload includes this attempt directory even when a retry
        // passes and Playwright discards its trace. Never let diagnostic I/O change a test outcome.
        writeFileSync(
          testInfo.outputPath('post-edit-ordering.json'),
          JSON.stringify({
            schema: 1,
            retry: testInfo.retry,
            actionCount,
            refreshCount,
            actionStatus,
            refreshStatus,
            actionResponseMs,
            refreshStartMs,
            refreshResponseMs,
            actionFinishMs,
            refreshFinishMs,
            dialogHiddenMs,
            revisedVisibleMs,
            actionFailed,
            refreshFailed,
            overlapKnown,
            refreshBeforeActionFinish: overlapKnown && refreshStartedAt < actionFinishedAt,
          }) + '\n',
          { mode: 0o600 },
        );
      } catch {
        // Best-effort diagnostic only.
      }
    },
  };
}
