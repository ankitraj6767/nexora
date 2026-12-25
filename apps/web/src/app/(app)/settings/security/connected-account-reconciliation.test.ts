import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import type { ConnectedAccountsStatus } from './ConnectedAccountsPanel';

type Result = { ok: boolean; code?: string; error?: string; url?: string };
type Props = {
  children?: ReactNode;
  onClick?: () => void;
  onChange?: (event: unknown) => void;
  disabled?: boolean;
  'data-testid'?: string;
  role?: string;
  id?: string;
};
function nodes(node: ReactNode): ReactElement<Props>[] {
  return isValidElement<Props>(node)
    ? [node, ...Children.toArray(node.props.children).flatMap(nodes)]
    : [];
}
const output = ts.transpileModule(
  readFileSync(new URL('./ConnectedAccountsPanel.tsx', import.meta.url), 'utf8'),
  {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
const initial: ConnectedAccountsStatus = {
  providers: ['GOOGLE', 'APPLE'],
  connected: [
    { provider: 'GOOGLE', email: 'fixture@example.test', linkedAt: '2026-12-25T00:00:00Z' },
  ],
  confirmWith: 'password',
  hasPassword: true,
};

function mount() {
  const slots: unknown[] = [];
  let cursor = 0;
  let pending: Promise<void> | undefined;
  const disconnect = vi.fn<
    (
      userId: string,
      binding: string,
      provider: string,
      previousLink: string,
      password: string | undefined,
    ) => Promise<Result>
  >(() => Promise.resolve({ ok: true }));
  const verifyCurrentStepUpScope = vi
    .fn<() => Promise<{ ok: boolean }>>()
    .mockResolvedValue({ ok: true });
  const reload = vi.fn();
  const assign = vi.fn();
  const location = { reload, assign, href: 'https://fixture.test/settings/security' };
  const connect = vi.fn<(...args: string[]) => Promise<Result>>();
  let cleanup: (() => void) | undefined;
  const exports = {} as typeof import('./ConnectedAccountsPanel');
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    react: {
      useState(initialValue: unknown) {
        const i = cursor++;
        if (!(i in slots)) slots[i] = initialValue;
        return [
          slots[i],
          (next: unknown) => {
            slots[i] =
              typeof next === 'function' ? (next as (prior: unknown) => unknown)(slots[i]) : next;
          },
        ];
      },
      useRef(initialValue: unknown) {
        const i = cursor++;
        if (!(i in slots)) slots[i] = { current: initialValue };
        return slots[i];
      },
      useEffect: (effect: () => () => void) => {
        cleanup ??= effect();
      },
      useTransition: () => [
        Boolean(pending),
        (action: () => Promise<void>) => {
          pending = action().finally(() => {
            pending = undefined;
          });
        },
      ],
    },
    './security-actions': { disconnect, beginConnect: connect },
    './step-up-actions': { verifyCurrentStepUpScope },
    './useStepUp': {
      useStepUp: () => ({ guard: (action: () => Promise<Result>) => action(), prompt: null }),
    },
    '@/i18n/client': { useT: () => (key: string) => key },
  };
  const load = compileFunction(output, ['exports', 'require', 'window']) as (
    exports: typeof import('./ConnectedAccountsPanel'),
    require: (id: string) => unknown,
    window: unknown,
  ) => void;
  load(
    exports,
    (id) => {
      if (!(id in deps)) throw new Error('Unexpected dependency ' + id);
      return deps[id];
    },
    { location },
  );
  function render(status = initial) {
    cursor = 0;
    const tree = nodes(
      exports.ConnectedAccountsPanel({
        userId: 'fixture-owner',
        binding: 'fixture-binding',
        status,
        factors: { code: false, passkey: false },
        notice: null,
      }),
    );
    const buttons = (label: string) =>
      tree.filter(
        (n) =>
          n.type === 'button' &&
          (n.props.children === label || nodes(n).some((child) => child.props.children === label)),
      );
    return {
      google: tree.find((n) => n.props['data-testid'] === 'connected-google')?.props.children,
      apple: tree.find((n) => n.props['data-testid'] === 'connected-apple')?.props.children,
      status: tree.find((n) => n.props.role === 'status')?.props.children,
      choose: () => buttons('security.connected.disconnect')[0]?.props.onClick?.(),
      chooseConnect: () => buttons('security.connected.connect')[0]?.props.onClick?.(),
      connectSubmit: async () => {
        buttons('security.connected.continueTo').at(-1)?.props.onClick?.();
        await pending;
      },
      password: () =>
        tree
          .find((n) => n.props.id === 'connected-password')
          ?.props.onChange?.({ target: { value: 'fixture-password' } }),
      submit: async () => {
        buttons('security.connected.disconnect').at(-1)?.props.onClick?.();
        await pending;
      },
      hasReload: () => buttons('security.totp.reloadSettings').length > 0,
    };
  }
  return {
    render,
    disconnect,
    connect,
    assign,
    verifyCurrentStepUpScope,
    detach: () => cleanup?.(),
  };
}
it('shows only exact acknowledged unlink even when an equivalent stale server prop returns, and never hides a newer relink', async () => {
  const f = mount();
  expect(f.render().google).toBe('security.connected.connectedAs');
  f.render().choose();
  f.render().password();
  await f.render().submit();
  expect(f.disconnect).toHaveBeenCalledExactlyOnceWith(
    'fixture-owner',
    'fixture-binding',
    'google',
    JSON.stringify(['google', initial.connected[0]!.linkedAt, initial.connected[0]!.email]),
    'fixture-password',
  );
  expect(
    f.render({ ...initial, connected: initial.connected.map((row) => ({ ...row })) }).google,
  ).toBe('security.connected.notConnected');
  expect(f.render().apple).toBe('security.connected.notConnected');
  expect(f.render().status).toBe('security.connected.disconnected');
  const relinked = {
    ...initial,
    connected: [{ ...initial.connected[0]!, linkedAt: '2026-12-26T00:00:00Z' }],
  };
  expect(f.render(relinked).google).toBe('security.connected.connectedAs');
});
it('an uncertain unlink retains the previous row, offers a fresh settings read, and never auto replays', async () => {
  const f = mount();
  f.disconnect.mockResolvedValueOnce({ ok: false, code: 'UNLINK_UNCONFIRMED' });
  f.render().choose();
  f.render().password();
  await f.render().submit();
  expect(f.render().google).toBe('security.connected.connectedAs');
  expect(f.render().status).toBeUndefined();
  expect(f.render().hasReload()).toBe(true);
  await f.render().submit();
  expect(f.disconnect).toHaveBeenCalledTimes(1);
});

it('retires a late link response and never navigates from a detached settings panel', async () => {
  const f = mount();
  let settle!: (result: Result) => void;
  f.connect.mockReturnValue(
    new Promise((resolve) => {
      settle = resolve;
    }),
  );
  f.render().chooseConnect();
  f.render().password();
  const result = f.render().connectSubmit();
  f.detach();
  settle({ ok: true, url: 'https://fixture.invalid/never-open' });
  await result;
  expect(f.connect).toHaveBeenCalledOnce();
  expect(f.assign).not.toHaveBeenCalled();
});
it('withholds navigation and repeated mutation after ambiguous link attempt', async () => {
  const f = mount();
  f.connect.mockResolvedValue({ ok: false, code: 'LINK_BEGIN_UNCONFIRMED' });
  f.render().chooseConnect();
  f.render().password();
  await f.render().connectSubmit();
  expect(f.render().hasReload()).toBe(true);
  await f.render().connectSubmit();
  expect(f.connect).toHaveBeenCalledOnce();
  expect(f.assign).not.toHaveBeenCalled();
});

it('does not hide a previous link when the client owner changes before the acknowledged readback is shown', async () => {
  const f = mount();
  f.verifyCurrentStepUpScope.mockResolvedValueOnce({ ok: false });
  f.render().choose();
  f.render().password();
  await f.render().submit();
  expect(f.render().google).toBe('security.connected.connectedAs');
  expect(f.render().status).toBeUndefined();
  expect(f.render().hasReload()).toBe(true);
  expect(f.disconnect).toHaveBeenCalledOnce();
});
