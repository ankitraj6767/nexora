import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import * as React from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import type { DataRequestView } from '@/lib/types';

type Panel = typeof import('./ExportPanel').ExportPanel;
const outputs = {} as { ExportPanel: Panel };
const requestExport = vi.fn();
const downloadExport = vi.fn();

const source = ts.transpileModule(
  readFileSync(new URL('./ExportPanel.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'ExportPanel.tsx',
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
const dependencies: Record<string, unknown> = {
  react: React,
  'react/jsx-runtime': { Fragment, jsx, jsxs },
  '@/i18n/client': { useLocale: () => ({ t: (key: string) => key, formatLocale: 'en' }) },
  '@/lib/format': {
    absoluteTime: (value: string) => value,
    relativeTime: (value: string) => value,
  },
  './account-actions': { requestExport, downloadExport },
  '../security/step-up-actions': { verifyCurrentStepUpScope: vi.fn() },
};
const load = compileFunction(source, ['exports', 'require']) as (
  exports: { ExportPanel: Panel },
  require: (specifier: string) => unknown,
) => void;
load(outputs, (specifier) => {
  if (!(specifier in dependencies)) throw Error(`Unexpected export test dependency: ${specifier}`);
  return dependencies[specifier];
});

function request(status: string, overrides: Partial<DataRequestView> = {}): DataRequestView {
  return {
    requestId: `fixture-${status.toLowerCase()}`,
    type: 'EXPORT',
    status,
    cancellable: false,
    downloadable: false,
    createdAt: '2026-06-01T00:00:00Z',
    ...overrides,
  };
}

function render(requests: DataRequestView[] | null): string {
  const markup = renderToStaticMarkup(
    React.createElement(outputs.ExportPanel, {
      requests,
      scope: { userId: 'fixture-owner', binding: 'fixture-binding' },
    }),
  );
  expect(requestExport).not.toHaveBeenCalled();
  expect(downloadExport).not.toHaveBeenCalled();
  return markup;
}

it('shows a permanently refused export and its reason, never a false being-prepared notice', () => {
  const rejected = request('REJECTED', { failureReason: 'Synthetic permanent export failure.' });
  const html = render([rejected]);
  expect(html).toContain('REJECTED');
  expect(html).toContain('Synthetic permanent export failure.');
  expect(html).not.toContain('accountData.exportInFlight');
  expect(html).not.toContain('accountData.checkExportStatus');
  expect(html).not.toContain('settings.exportParts.get');
  expect(html).toContain('accountData.requestExport');
});

it('does not mistake a terminal cancellation with no completion time for ongoing preparation', () => {
  const html = render([request('CANCELLED')]);
  expect(html).toContain('CANCELLED');
  expect(html).not.toContain('accountData.exportInFlight');
  expect(html).not.toContain('accountData.checkExportStatus');
  expect(html).not.toContain('settings.exportParts.get');
});

it.each(['RECEIVED', 'VERIFIED', 'IN_PROGRESS'])(
  'still shows ongoing preparation for a protected %s response',
  (status) => {
    const html = render([request(status), request('REJECTED')]);
    expect(html).toContain('accountData.exportInFlight');
    expect(html).not.toContain('accountData.requestExport');
    expect(html).toMatch(
      /<form (?=[^>]*action="\/settings\/account")(?=[^>]*method="get")[^>]*><button [^>]*type="submit"[^>]*>accountData.checkExportStatus<\/button><\/form>/,
    );
  },
);

it('still defers archive download availability to its protected flag', () => {
  const unavailable = request('COMPLETED', { completedAt: '2026-06-02T00:00:00Z' });
  const available = {
    ...unavailable,
    downloadable: true,
    downloadExpiresAt: '2026-06-09T00:00:00Z',
  };
  expect(render([unavailable])).not.toContain('settings.exportParts.get');
  const html = render([available]);
  expect(html).toContain('settings.exportParts.get');
  expect(html).not.toContain('accountData.exportInFlight');
});

it('can check status without claiming unknown export history is empty', () => {
  const html = render(null);
  expect(html).toContain('accountData.checkExportStatus');
  expect(html).not.toContain('accountData.noExports');
  expect(html).not.toContain('accountData.exportInFlight');
  expect(html).not.toContain('settings.exportParts.get');
});

it('shows an empty history only for an authoritative empty request list', () => {
  const html = render([]);
  expect(html).toContain('accountData.noExports');
  expect(html).toContain('accountData.requestExport');
  expect(html).not.toContain('accountData.checkExportStatus');
});
