import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { beforeEach, expect, it, vi } from 'vitest';
import type { TransparencyReport } from '@/lib/types';
type Props = {
  children?: ReactNode;
  label?: string;
  disabled?: boolean;
  onConfirm?: () => Promise<void>;
  onClick?: () => void;
};
type Component = typeof import('./PublishReport').PublishReport;
const report: TransparencyReport = {
  id: '00000000-0000-4000-8000-000000000001',
  periodStart: '2026-11-01',
  periodEnd: '2026-11-30',
  status: 'DRAFT',
  generatedAt: '2026-12-25T12:00:00Z',
  generatedBy: '00000000-0000-4000-8000-000000000002',
  suppressionThreshold: 10,
  body: {
    periodStart: '2026-11-01',
    periodEnd: '2026-11-30',
    suppressionThreshold: 10,
    reports: { total: '<10', breakdown: {} },
    cases: { total: '<10', breakdown: {} },
    decisions: { total: '<10', byAction: {}, byReason: {}, reversed: '<10' },
    appeals: { filed: '<10', decided: '<10', overturned: '<10', byOutcome: {} },
    timeToDecision: { decidedCases: '<10', medianSeconds: null },
    geoRestrictions: { total: '<10', fromLegalNotices: '<10' },
  },
};
const publish = vi.fn(),
  read = vi.fn(),
  refresh = vi.fn();
const source = ts.transpileModule(
  readFileSync(new URL('./PublishReport.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'PublishReport.tsx',
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
const load = compileFunction(source, ['exports', 'require']) as (
  exports: { PublishReport: Component },
  dependency: (name: string) => unknown,
) => void;
function elements(node: ReactNode): ReactElement<Props>[] {
  if (!isValidElement<Props>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(elements)];
}
function fixture() {
  const hooks: unknown[] = [];
  let at = 0;
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/navigation': { useRouter: () => ({ refresh }) },
    '../Confirm': { ConfirmButton: 'fixture-confirm', Feedback: 'fixture-feedback' },
    './actions': { publishReport: publish, readReport: read },
    react: {
      useRef: (value: unknown) => {
        const i = at++;
        if (!(i in hooks)) hooks[i] = { current: value };
        return hooks[i];
      },
      useState: (value: unknown) => {
        const i = at++;
        if (!(i in hooks)) hooks[i] = value;
        return [
          hooks[i],
          (v: unknown) => {
            hooks[i] = v;
          },
        ];
      },
    },
  };
  const exports = {} as { PublishReport: Component };
  load(exports, (name) => {
    if (!(name in deps)) throw Error(name);
    return deps[name];
  });
  return {
    render: () => {
      at = 0;
      const nodes = elements(
        exports.PublishReport({ report, period: 'Synthetic reviewed period' }),
      );
      return {
        confirm: nodes.find((n) => n.type === 'fixture-confirm')?.props,
        read: nodes.find((n) => n.type === 'button' && n.props.children === 'Read current report')
          ?.props,
      };
    },
  };
}
beforeEach(() => vi.resetAllMocks());
it('lost publish receipt blocks duplicate publish and only a read can unlock a still-draft report', async () => {
  const f = fixture();
  publish.mockRejectedValue(new Error('transport'));
  const action = f.render().confirm?.onConfirm;
  await Promise.all([action?.(), action?.()]);
  expect(publish).toHaveBeenCalledExactlyOnceWith(report);
  expect(f.render().confirm?.disabled).toBe(true);
  await f.render().confirm?.onConfirm?.();
  expect(publish).toHaveBeenCalledTimes(1);
  read.mockResolvedValue({ report });
  f.render().read?.onClick?.();
  await vi.waitFor(() => expect(f.render().confirm?.disabled).toBe(false));
  expect(read).toHaveBeenCalledExactlyOnceWith(report);
  expect(publish).toHaveBeenCalledTimes(1);
});
it('terminal read does not publish again and leaves irreversible action disabled', async () => {
  const f = fixture();
  publish.mockResolvedValue({ check: true, error: 'Unconfirmed' });
  await f.render().confirm?.onConfirm?.();
  read.mockResolvedValue({
    report: {
      ...report,
      status: 'PUBLISHED',
      publishedBy: report.generatedBy,
      publishedAt: report.generatedAt,
    },
  });
  f.render().read?.onClick?.();
  await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
  expect(f.render().confirm?.disabled).toBe(true);
  expect(publish).toHaveBeenCalledTimes(1);
});
