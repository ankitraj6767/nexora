import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { beforeEach, expect, it, vi } from 'vitest';
import type { DeadLetterTarget } from './dead-letter-receipt';
import type { DeadLetterActionResult } from './actions';

type Component = typeof import('./ResolveControls').ResolveControls;
type Props = {
  children?: ReactNode;
  label?: string;
  disabled?: boolean;
  run?: (note: string) => Promise<DeadLetterActionResult>;
};
const target: DeadLetterTarget = {
  entry: {
    id: '00000000-0000-4000-8000-000000000001',
    originalEventId: '00000000-0000-4000-8000-000000000002',
    aggregateId: '00000000-0000-4000-8000-000000000003',
    aggregateType: 'Synthetic',
    eventType: 'Synthetic.Fixture',
    createdAt: '2026-12-24T00:00:00Z',
    attempts: 5,
  },
  outboxRowExists: true,
  outboxPublished: false,
  outboxAttempts: 5,
  replayable: true,
};
const replay = vi.fn(),
  discard = vi.fn();
const source = ts.transpileModule(
  readFileSync(new URL('./ResolveControls.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'ResolveControls.tsx',
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
const load = compileFunction(source, ['exports', 'require']) as (
  exports: { ResolveControls: Component },
  dependency: (name: string) => unknown,
) => void;
function elements(node: ReactNode): ReactElement<Props>[] {
  if (!isValidElement<Props>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(elements)];
}
function fixture(displayed: DeadLetterTarget = target) {
  const hooks: unknown[] = [];
  let at = 0;
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    '@/lib/limits': { DEAD_LETTER_NOTE_MAX: 900, NOTE_MIN: 3 },
    '../NoteAction': { NoteAction: 'fixture-note' },
    './actions': { replayDeadLetter: replay, discardDeadLetter: discard },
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
          (value: unknown) => {
            hooks[slot] = value;
          },
        ];
      },
    },
  };
  const exports = {} as { ResolveControls: Component };
  load(exports, (name) => {
    if (!(name in deps)) throw Error(name);
    return deps[name];
  });
  function render() {
    at = 0;
    const nodes = elements(exports.ResolveControls({ target: displayed }));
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
      refresh: nodes.some((n) => n.type === 'button' && n.props.children === 'Refresh entry'),
    };
  }
  return { render };
}
beforeEach(() => vi.resetAllMocks());
it('single explicit confirmation; concurrent opposite resolution cannot submit', async () => {
  const f = fixture();
  const same = f.render();
  replay.mockResolvedValue({ success: 'Queued replay' });
  await Promise.all([
    same.run('Replay event', 'Synthetic note'),
    same.run('Discard event', 'Other note'),
  ]);
  expect(replay).toHaveBeenCalledExactlyOnceWith(target, 'Synthetic note');
  expect(discard).not.toHaveBeenCalled();
  expect(f.render().disabled('Replay event')).toBe(true);
  expect(f.render().disabled('Discard event')).toBe(true);
  expect(f.render().refresh).toBe(true);
});
it('lost response blocks both controls while the caller retains its note until a fresh read', async () => {
  const f = fixture();
  discard.mockRejectedValue(Error('transport'));
  const result = await f.render().run('Discard event', 'Synthetic note');
  expect(result.check).toBe(true);
  expect(result.success).toBeUndefined();
  expect(f.render().disabled('Replay event')).toBe(true);
  expect(f.render().disabled('Discard event')).toBe(true);
  await f.render().run('Replay event', 'Synthetic note');
  expect(replay).not.toHaveBeenCalled();
  expect(discard).toHaveBeenCalledTimes(1);
  expect(f.render().refresh).toBe(true);
});
it('nonreplayable target only exposes discard', () => {
  const f = fixture({ ...target, replayable: false, outboxPublished: true });
  expect(f.render().has('Replay event')).toBe(false);
  expect(f.render().has('Discard event')).toBe(true);
});
