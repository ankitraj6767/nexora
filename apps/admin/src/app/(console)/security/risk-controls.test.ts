import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { beforeEach, expect, it, vi } from 'vitest';
import type { RiskTarget } from './risk-receipt';
import type { RiskActionResult } from './actions';

type Component = typeof import('./accounts/[userId]/RiskControls').RiskControls;
type Props = {
  children?: ReactNode;
  label?: string;
  id?: string;
  value?: string;
  disabled?: boolean;
  onChange?: (event: { target: { value: string } }) => void;
  onClick?: () => Promise<void>;
  onConfirm?: () => Promise<void>;
  run?: (note: string) => Promise<RiskActionResult>;
  result?: RiskActionResult | null;
};
const id = '00000000-0000-4000-8000-000000000001',
  actor = '00000000-0000-4000-8000-000000000002';
const before: RiskTarget = {
  userId: id,
  score: 5,
  computedLevel: 'T1',
  effectiveLevel: 'T1',
  signalCount: 1,
  stale: false,
  computedAt: '2026-12-25T00:00:00Z',
};
const expiry = '2026-12-26T12:00',
  note = 'Synthetic staff reason for risk override';
const pinned: RiskTarget = {
  ...before,
  effectiveLevel: 'T2',
  override: {
    trustLevel: 'T2',
    setBy: actor,
    reason: note,
    createdAt: '2026-12-25T01:00:00Z',
    expiresAt: '2026-12-26T12:00:00Z',
    previousLevel: 'T1',
  },
};
const pin = vi.fn(),
  clear = vi.fn(),
  recompute = vi.fn(),
  read = vi.fn();
const source = ts.transpileModule(
  readFileSync(new URL('./accounts/[userId]/RiskControls.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'RiskControls.tsx',
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
const load = compileFunction(source, ['exports', 'require']) as (
  exports: { RiskControls: Component },
  dependency: (name: string) => unknown,
) => void;
function elements(node: ReactNode): ReactElement<Props>[] {
  if (!isValidElement<Props>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(elements)];
}
function fixture(target: RiskTarget = before) {
  const hooks: unknown[] = [];
  let at = 0;
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    '@/lib/limits': {
      APPROVAL_REASON_MIN: 10,
      JUSTIFICATION_MIN: 20,
      REASON_MAX: 500,
      TRUST_OVERRIDE_MAX_DAYS: 90,
    },
    '../../../Confirm': { ConfirmButton: 'fixture-confirm', Feedback: 'fixture-feedback' },
    '../../../NoteAction': { NoteAction: 'fixture-note' },
    '../../actions': {
      overrideTrust: pin,
      clearTrustOverride: clear,
      recomputeRisk: recompute,
      reloadRisk: read,
    },
    react: {
      useId: () => 'risk',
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
  const exports = {} as { RiskControls: Component };
  load(exports, (name) => {
    if (!(name in deps)) throw Error(name);
    return deps[name];
  });
  function render() {
    at = 0;
    const nodes = elements(exports.RiskControls({ target }));
    const byId = (field: string) => nodes.find((n) => n.props.id === `risk-${field}`);
    const confirm = nodes.find(
      (n) => n.type === 'fixture-confirm' && n.props.label === 'Pin level',
    );
    const clearButton = nodes.find(
      (n) => n.type === 'fixture-note' && n.props.label === 'Remove override',
    );
    const readButton = nodes.find(
      (n) => n.type === 'button' && n.props.children === 'Read current account risk',
    );
    const recomputeButton = nodes.find(
      (n) => n.type === 'button' && n.props.children === 'Recompute score',
    );
    return {
      type: (field: string, value: string) => byId(field)?.props.onChange?.({ target: { value } }),
      input: (field: string) => byId(field)?.props.value,
      pin: () => {
        if (!confirm?.props.onConfirm) throw Error('Pin');
        return confirm.props.onConfirm();
      },
      clear: (reason: string) => {
        if (!clearButton?.props.run) throw Error('Clear');
        return clearButton.props.run(reason);
      },
      read: () => {
        if (!readButton?.props.onClick) throw Error('Read');
        return readButton.props.onClick();
      },
      recompute: () => {
        if (!recomputeButton?.props.onClick) throw Error('Recompute');
        return recomputeButton.props.onClick();
      },
      pinDisabled: confirm?.props.disabled,
      clearDisabled: clearButton?.props.disabled,
      hasClear: Boolean(clearButton),
      hasRead: Boolean(readButton),
    };
  }
  return { render };
}
beforeEach(() => vi.resetAllMocks());
function draft(f: ReturnType<typeof fixture>) {
  f.render().type('level', 'T2');
  f.render().type('expires', expiry);
  f.render().type('reason', note);
}
it('confirmed pin only once, clears submitted reason, blocks until explicit current risk read', async () => {
  const f = fixture();
  draft(f);
  const same = f.render();
  pin.mockResolvedValue({ risk: pinned, success: 'Confirmed' });
  await Promise.all([same.pin(), same.pin()]);
  expect(pin).toHaveBeenCalledExactlyOnceWith(before, 'T2', new Date(expiry).toISOString(), note);
  expect(f.render().input('reason')).toBe('');
  expect(f.render().pinDisabled).toBe(true);
  expect(f.render().hasRead).toBe(true);
  read.mockResolvedValue({ risk: pinned });
  await f.render().read();
  expect(read).toHaveBeenCalledExactlyOnceWith(pinned);
  expect(f.render().hasClear).toBe(true);
  expect(pin).toHaveBeenCalledTimes(1);
});
it('ambiguous pin retains all draft values and never retries automatically after read', async () => {
  const f = fixture();
  draft(f);
  pin.mockRejectedValue(Error('transport'));
  await f.render().pin();
  expect(f.render().input('reason')).toBe(note);
  expect(f.render().input('expires')).toBe(expiry);
  expect(f.render().input('level')).toBe('T2');
  expect(f.render().pinDisabled).toBe(true);
  await f.render().pin();
  expect(pin).toHaveBeenCalledTimes(1);
  read.mockResolvedValue({ risk: before });
  await f.render().read();
  expect(f.render().input('reason')).toBe(note);
  expect(f.render().pinDisabled).toBe(false);
  expect(pin).toHaveBeenCalledTimes(1);
});
it('concurrent recompute and clear cannot both submit and confirmed clear retained while blocked', async () => {
  const f = fixture(pinned);
  clear.mockResolvedValue({ risk: before, success: 'Removed' });
  const same = f.render();
  await Promise.all([same.clear(note), same.recompute()]);
  expect(clear).toHaveBeenCalledExactlyOnceWith(pinned, note);
  expect(recompute).not.toHaveBeenCalled();
  expect(f.render().clearDisabled).toBe(true);
  expect(f.render().hasClear).toBe(true);
  read.mockResolvedValue({ risk: before });
  await f.render().read();
  expect(f.render().hasClear).toBe(false);
});
