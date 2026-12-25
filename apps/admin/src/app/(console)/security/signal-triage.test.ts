import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { beforeEach, expect, it, vi } from 'vitest';
import type { SecuritySignal } from '@/lib/types';
import type { TriageActionResult } from './actions';
import { targetView } from './signal-receipt';

type Component = typeof import('./SignalTriage').SignalTriage;
type Props = {
  children?: ReactNode;
  label?: string;
  disabled?: boolean;
  run?: (note: string) => Promise<TriageActionResult>;
};
const signal: SecuritySignal = {
  id: '00000000-0000-4000-8000-000000000001',
  subjectUserId: '00000000-0000-4000-8000-000000000002',
  type: 'ACCOUNT_SECURITY_CHANGE',
  subjectType: 'USER',
  score: 0.5,
  detector: 'synthetic',
  occurrences: 1,
  status: 'OPEN',
  firstSeenAt: '2026-12-24T00:00:00Z',
  lastSeenAt: '2026-12-24T00:00:00Z',
  detail: { fixture: 'not returned' },
};
const triage = vi.fn();
const source = ts.transpileModule(
  readFileSync(new URL('./SignalTriage.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'SignalTriage.tsx',
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
const load = compileFunction(source, ['exports', 'require']) as (
  exports: { SignalTriage: Component },
  dependency: (name: string) => unknown,
) => void;
function elements(node: ReactNode): ReactElement<Props>[] {
  if (!isValidElement<Props>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(elements)];
}
function fixture(value: SecuritySignal = signal) {
  const hooks: unknown[] = [];
  let at = 0;
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    '@/lib/limits': { REASON_MAX: 500, NOTE_MIN: 3 },
    '@/lib/format': { humanise: (name: string) => name },
    '../NoteAction': { NoteAction: 'fixture-note' },
    './actions': { triageSignal: triage },
    './signal-receipt': { targetView },
    react: {
      useRef: (initial: unknown) => {
        const slot = at++;
        if (!(slot in hooks)) hooks[slot] = { current: initial };
        return hooks[slot];
      },
      useState: (initial: unknown) => {
        const slot = at++;
        if (!(slot in hooks)) hooks[slot] = initial;
        return [
          hooks[slot],
          (v: unknown) => {
            hooks[slot] = v;
          },
        ];
      },
    },
  };
  const exports = {} as { SignalTriage: Component };
  load(exports, (name) => {
    if (!(name in deps)) throw Error(name);
    return deps[name];
  });
  function render() {
    at = 0;
    const nodes = elements(exports.SignalTriage({ signal: value }));
    const control = (label: string) =>
      nodes.find((n) => n.type === 'fixture-note' && n.props.label === label);
    return {
      disabled: (label: string) => control(label)?.props.disabled,
      has: (label: string) => Boolean(control(label)),
      run: (label: string, note: string) => {
        const action = control(label)?.props.run;
        if (!action) throw Error(label);
        return action(note);
      },
      refresh: nodes.some((n) => n.type === 'button' && n.props.children === 'Refresh signal'),
    };
  }
  return { render };
}
beforeEach(() => vi.resetAllMocks());
it('a confirmed triage submits once without details and blocks opposite concurrent confirmation', async () => {
  const f = fixture();
  const same = f.render();
  triage.mockResolvedValue({ success: 'Confirmed' });
  await Promise.all([same.run('Acknowledge', 'Synthetic note'), same.run('Dismiss', 'Other note')]);
  expect(triage).toHaveBeenCalledExactlyOnceWith(
    targetView(signal),
    'acknowledge',
    'Synthetic note',
  );
  expect(JSON.stringify(triage.mock.calls)).not.toContain('not returned');
  expect(f.render().disabled('Acknowledge')).toBe(true);
  expect(f.render().disabled('Dismiss')).toBe(true);
  expect(f.render().refresh).toBe(true);
});
it('ambiguous transport locks both controls for explicit read while note remains with caller', async () => {
  const f = fixture();
  triage.mockRejectedValue(Error('transport'));
  const result = await f.render().run('Dismiss', 'Synthetic note');
  expect(result.check).toBe(true);
  expect(result.success).toBeUndefined();
  expect(f.render().disabled('Acknowledge')).toBe(true);
  await f.render().run('Acknowledge', 'Synthetic note');
  expect(triage).toHaveBeenCalledTimes(1);
  expect(f.render().refresh).toBe(true);
});
it('legitimate opposite transition still appears after fresh status', () => {
  expect(
    fixture({ ...signal, status: 'ACKNOWLEDGED' })
      .render()
      .has('Dismiss'),
  ).toBe(true);
  expect(
    fixture({ ...signal, status: 'DISMISSED' })
      .render()
      .has('Acknowledge'),
  ).toBe(true);
  expect(
    fixture({ ...signal, status: 'ACKNOWLEDGED' })
      .render()
      .has('Acknowledge'),
  ).toBe(false);
});
