import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import ts from 'typescript';
import { expect, test } from 'vitest';
import { isUuid } from '@/lib/validate';

type Report = { id: string; status: string; periodStart: string; periodEnd: string };
type Outcome = {
  report?: Report;
  success?: string;
  error?: string;
  fieldErrors?: object;
  check?: true;
};
type Element = { type: unknown; props: Record<string, unknown> };
type Component = (props: {
  defaultStart: string;
  defaultEnd: string;
  latestEnd: string;
}) => Element;

const report = {
  id: 'd936097d-4cb9-4f0b-93be-c88d355641f2',
  status: 'DRAFT',
  periodStart: '2026-11-01',
  periodEnd: '2026-11-30',
};
const accepted = { report, success: 'Synthetic draft accepted' };
const origin = 'https://console.example/transparency-reports?before=opaque#window';
const props = {
  defaultStart: report.periodStart,
  defaultEnd: report.periodEnd,
  latestEnd: report.periodEnd,
};
const { outputText } = ts.transpileModule(
  readFileSync(new URL('./GenerateReportForm.tsx', import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } },
);

function fixture() {
  const hooks: unknown[] = [];
  const cleanups: (() => void)[] = [];
  const backendCalls: string[][] = [];
  const routerPushes: string[] = [];
  const assignments: string[] = [];
  const location = {
    href: origin,
    assign: (path: string) => {
      assignments.push(path);
    },
  };
  const create = (type: unknown, properties: Element['props']): Element => ({
    type,
    props: properties,
  });
  let index = 0;
  let mountEffects = true;
  let settle!: (receipt: Outcome) => void;
  const dependencies: Record<string, unknown> = {
    'react/jsx-runtime': { jsx: create, jsxs: create },
    'next/navigation': { useRouter: () => ({ push: (path: string) => routerPushes.push(path) }) },
    '@/lib/validate': { isUuid },
    '../Confirm': { Feedback: 'feedback-test' },
    './actions': {
      generateReport: (start: string, end: string) => {
        backendCalls.push([start, end]);
        return new Promise<Outcome>((resolve) => {
          settle = resolve;
        });
      },
    },
    react: {
      useId: () => 'test',
      useRef: (initial: unknown) => {
        const slot = index++;
        if (!(slot in hooks)) hooks[slot] = { current: initial };
        return hooks[slot];
      },
      useState: (initial: unknown) => {
        const slot = index++;
        if (!(slot in hooks)) hooks[slot] = initial;
        return [
          hooks[slot],
          (value: unknown) => {
            hooks[slot] = value;
          },
        ];
      },
      useEffect: (effect: () => () => void) => {
        if (mountEffects) cleanups.push(effect());
      },
    },
  };
  type Exports = { GenerateReportForm: Component };
  const exports = {} as Exports;
  const runComponent = compileFunction(outputText, ['require', 'exports', 'window']) as (
    require: (key: string) => unknown,
    exports: Exports,
    window: { location: typeof location },
  ) => void;
  runComponent(
    (key) => {
      expect(key in dependencies).toBe(true);
      return dependencies[key];
    },
    exports,
    { location },
  );

  function render() {
    index = 0;
    const output = exports.GenerateReportForm(props);
    mountEffects = false;
    return output;
  }
  function submit() {
    const evt = { preventDefault: () => undefined };
    return (render().props.onSubmit as (event: typeof evt) => Promise<void>)(evt);
  }
  return {
    submit,
    settle: (receipt: Outcome) => settle(receipt),
    render,
    backendCalls,
    routerPushes,
    assignments,
    location,
    unmount: () => cleanups.forEach((cleanup) => cleanup()),
  };
}

test('an exact accepted draft uses one authoritative native navigation, after one generation', async () => {
  const f = fixture();
  const pending = f.submit();
  expect(f.backendCalls).toEqual([[report.periodStart, report.periodEnd]]);
  expect(f.assignments).toEqual([]);
  expect(f.routerPushes).toEqual([]);

  f.settle(accepted);
  await pending;
  expect(f.assignments).toEqual([`/transparency-reports/${report.id}`]);
  expect(f.routerPushes).toEqual([]);
  expect(f.backendCalls).toHaveLength(1);
  expect(JSON.stringify(f.render())).toContain('Synthetic draft accepted');
});

test('invalid dates stay on the form, with the original field error and no navigation', async () => {
  const f = fixture();
  const pending = f.submit();
  f.settle({
    error: 'Synthetic invalid period',
    fieldErrors: { periodEnd: 'Synthetic end field failure' },
  });
  await pending;
  expect(JSON.stringify(f.render())).toContain('Synthetic end field failure');
  expect(JSON.stringify(f.render())).toContain('"aria-invalid":true');
  expect(f.assignments).toEqual([]);
  expect(f.routerPushes).toEqual([]);
  expect(f.backendCalls).toHaveLength(1);
});

test.each([
  { ...accepted, success: undefined },
  { ...accepted, error: 'Synthetic refused despite payload' },
  { ...accepted, report: { ...report, id: '/other' } },
  { ...accepted, report: { ...report, status: 'PUBLISHED' } },
  { ...accepted, report: { ...report, periodEnd: '2026-11-29' } },
])('does not navigate on a missing, incompatible, or unconfirmed receipt', async (receipt) => {
  const f = fixture();
  const pending = f.submit();
  f.settle(receipt);
  await pending;
  expect(f.assignments).toEqual([]);
  expect(f.routerPushes).toEqual([]);
  expect(f.backendCalls).toHaveLength(1);
});

test('a successful background completion does not hijack a changed route, cursor, fragment, or detached form', async () => {
  for (const moved of [
    'https://console.example/somewhere',
    'https://console.example/transparency-reports?before=other#window',
    'https://console.example/transparency-reports?before=opaque#another',
    origin,
  ]) {
    const f = fixture();
    const pending = f.submit();
    f.location.href = moved;
    if (moved === origin) f.unmount();
    f.settle(accepted);
    await pending;
    expect(f.assignments).toEqual([]);
    expect(f.routerPushes).toEqual([]);
    expect(f.backendCalls).toHaveLength(1);
  }
});

test('lost receipt blocks duplicate generation and preserves selected dates for explicit list readback', async () => {
  const f = fixture();
  const pending = f.submit();
  const duplicate = f.submit();
  f.settle({ check: true, error: 'Synthetic unconfirmed' });
  await Promise.all([pending, duplicate]);
  await f.submit();
  expect(f.backendCalls).toHaveLength(1);
  expect(f.assignments).toEqual([]);
  const rendered = JSON.stringify(f.render());
  expect(rendered).toContain('Check reports in a new tab');
  expect(rendered).toContain(report.periodStart);
  expect(rendered).toContain(report.periodEnd);
});
