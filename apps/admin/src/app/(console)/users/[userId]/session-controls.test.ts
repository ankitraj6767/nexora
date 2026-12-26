import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { beforeEach, expect, it, vi } from 'vitest';
import type { AdminSession } from '@/lib/types';
import type { AccountSessionSnapshot } from './AccountSessionRead';
type Props = {
  children?: ReactNode;
  label?: string;
  disabled?: boolean;
  onConfirm?: () => Promise<void>;
  onClick?: () => void;
  id?: string;
  value?: string;
  onChange?: (event: { target: { value: string } }) => void;
};
type Component = typeof import('./SessionsPanel').SessionsPanel;
const userId = '00000000-0000-4000-8000-000000000001';
const session: AdminSession = {
  sessionId: '00000000-0000-4000-8000-000000000002',
  createdAt: '2026-12-25T12:00:00Z',
  lastSeenAt: '2026-12-25T12:01:00Z',
  authMethods: ['pwd'],
};
const reason = 'Synthetic session revocation reason';
const one = vi.fn(),
  all = vi.fn(),
  read = vi.fn();
const source = ts.transpileModule(
  readFileSync(new URL('./SessionsPanel.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'SessionsPanel.tsx',
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
const load = compileFunction(source, ['exports', 'require']) as (
  exports: { SessionsPanel: Component },
  dependency: (name: string) => unknown,
) => void;
function elements(node: ReactNode): ReactElement<Props>[] {
  if (!isValidElement<Props>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(elements)];
}
function fixture() {
  let sessions = [session];
  let snapshot: AccountSessionSnapshot | null = null;
  const hooks: unknown[] = [];
  let at = 0;
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    '@/lib/format': {
      shortId: (value: string) => value.slice(0, 8),
      timestamp: (value: string) => value,
    },
    '@/lib/limits': { JUSTIFICATION_MIN: 20, REASON_MAX: 500 },
    '../../Panel': { Empty: 'fixture-empty' },
    '../../Confirm': { ConfirmButton: 'fixture-confirm', Feedback: 'fixture-feedback' },
    './actions': { endSession: one, endAllSessions: all, reloadSessions: read },
    './AccountSessionRead': { useAccountSessionRead: () => ({ snapshot }) },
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
  const exports = {} as { SessionsPanel: Component };
  load(exports, (name) => {
    if (!(name in deps)) throw Error(name);
    return deps[name];
  });
  return {
    replaceAccountRead: (next: AccountSessionSnapshot) => {
      snapshot = next;
    },
    replaceServerSessions: (fresh: AdminSession[]) => {
      sessions = fresh;
    },
    render: () => {
      at = 0;
      const nodes = elements(exports.SessionsPanel({ userId, handle: 'synthetic', sessions }));
      return {
        confirm: (label: string) =>
          nodes.find((n) => n.type === 'fixture-confirm' && n.props.label === label)?.props,
        read: nodes.find((n) => n.type === 'button' && n.props.children === 'Read current sessions')
          ?.props,
        reason: nodes.find((n) => n.props.id === 'session-reason')?.props,
        empty: nodes.some((n) => n.type === 'fixture-empty'),
        unknown: nodes.some(
          (n) =>
            n.props.children ===
            'The current live sessions could not be confirmed. Read the current sessions before acting.',
        ),
      };
    },
  };
}
beforeEach(() => vi.resetAllMocks());
it('one exact receipt reads authoritative sessions, removes only by readback', async () => {
  const f = fixture();
  one.mockResolvedValue({ sessionsEnded: 1, success: 'Session ended' });
  read.mockResolvedValue({ sessions: [] });
  await f.render().confirm('End')?.onConfirm?.();
  expect(one).toHaveBeenCalledExactlyOnceWith(userId, session.sessionId);
  expect(read).toHaveBeenCalledExactlyOnceWith(userId);
  expect(f.render().empty).toBe(true);
  expect(f.render().confirm('End')).toBeUndefined();
});
it('lost all receipt preserves reason and locks both controls until explicit read, no replay', async () => {
  const f = fixture();
  f.render().reason?.onChange?.({ target: { value: reason } });
  all.mockRejectedValue(new Error('transport'));
  const before = f.render();
  await Promise.all([
    before.confirm('End all sessions')?.onConfirm?.(),
    before.confirm('End')?.onConfirm?.(),
  ]);
  expect(all).toHaveBeenCalledExactlyOnceWith(userId, reason);
  expect(one).not.toHaveBeenCalled();
  expect(f.render().reason?.value).toBe(reason);
  expect(f.render().confirm('End')?.disabled).toBe(true);
  expect(f.render().confirm('End all sessions')?.disabled).toBe(true);
  read.mockResolvedValue({ sessions: [session] });
  f.render().read?.onClick?.();
  await vi.waitFor(() => expect(f.render().confirm('End')?.disabled).toBe(false));
  expect(f.render().reason?.value).toBe(reason);
  expect(all).toHaveBeenCalledTimes(1);
});
it('successful revocation with failed independent read keeps confirmed receipt and blocks another write', async () => {
  const f = fixture();
  one.mockResolvedValue({ sessionsEnded: 1, success: 'Session ended' });
  read.mockResolvedValue({ error: 'Read failed' });
  await f.render().confirm('End')?.onConfirm?.();
  expect(f.render().confirm('End')?.disabled).toBe(true);
  await f.render().confirm('End')?.onConfirm?.();
  expect(one).toHaveBeenCalledTimes(1);
});

it('a conflicting post-revoke list never permits a duplicate decision until the exact ended ID disappears', async () => {
  const f = fixture();
  one.mockResolvedValue({ sessionsEnded: 1, success: 'Session ended' });
  read.mockResolvedValueOnce({ sessions: [session] }).mockResolvedValueOnce({ sessions: [] });
  await f.render().confirm('End')?.onConfirm?.();
  expect(f.render().confirm('End')?.disabled).toBe(true);
  await f.render().confirm('End')?.onConfirm?.();
  expect(one).toHaveBeenCalledTimes(1);
  f.render().read?.onClick?.();
  await vi.waitFor(() => expect(f.render().empty).toBe(true));
  expect(read).toHaveBeenCalledTimes(2);
});

it('a subsequent server refresh from another account operation replaces the earlier list', async () => {
  const f = fixture();
  one.mockResolvedValue({ sessionsEnded: 1, success: 'Session ended' });
  read.mockResolvedValue({ sessions: [] });
  await f.render().confirm('End')?.onConfirm?.();
  expect(f.render().empty).toBe(true);
  f.replaceServerSessions([{ ...session, sessionId: '00000000-0000-4000-8000-000000000003' }]);
  expect(f.render().empty).toBe(false);
  expect(f.render().confirm('End')).toBeDefined();
});

it('confirmed account-state independent session read replaces stale server list, not inferred count', () => {
  const f = fixture();
  expect(f.render().empty).toBe(false);
  f.replaceAccountRead({ userId, value: [] });
  expect(f.render().empty).toBe(true);
  expect(f.render().confirm('End')).toBeUndefined();
});
it('unconfirmed post-state session read hides stale count and enables exact read-only recovery', async () => {
  const f = fixture();
  f.replaceAccountRead({ userId, value: null });
  expect(f.render().unknown).toBe(true);
  expect(f.render().empty).toBe(false);
  expect(f.render().confirm('End')).toBeUndefined();
  expect(f.render().confirm('End all sessions')?.disabled).toBe(true);
  read.mockResolvedValue({ sessions: [] });
  f.render().read?.onClick?.();
  await vi.waitFor(() => expect(f.render().empty).toBe(true));
  expect(read).toHaveBeenCalledExactlyOnceWith(userId);
  expect(one).not.toHaveBeenCalled();
  expect(all).not.toHaveBeenCalled();
});
it('different account read cannot overwrite this target sessions', () => {
  const f = fixture();
  f.replaceAccountRead({ userId: '00000000-0000-4000-8000-000000000003', value: [] });
  expect(f.render().empty).toBe(false);
  expect(f.render().confirm('End')).toBeDefined();
});
