import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import { confirmedRequestDestination } from './confirmed-request-destination';

type Result = { ok: boolean; code?: string; error?: string };
type Props = {
  children?: ReactNode;
  disabled?: boolean;
  role?: string;
  href?: string;
  onClick?: () => void;
};
function nodes(node: ReactNode): ReactElement<Props>[] {
  return isValidElement<Props>(node)
    ? [node, ...Children.toArray(node.props.children).flatMap(nodes)]
    : [];
}
const surfaces = [
  [
    'RequestRowActions',
    './requests/RequestRowActions.tsx',
    'messages.declineYes',
    '/messages/requests',
  ],
  ['RequestDecision', './[conversationId]/RequestDecision.tsx', 'messages.decline', '/messages'],
] as const;
function mount(surface: (typeof surfaces)[number], claimDecision?: () => boolean) {
  let cursor = 0;
  const state: unknown[] = [];
  let pending: Promise<void> | undefined;
  const accept = vi.fn<() => Promise<Result>>();
  const decline = vi.fn<(id: string) => Promise<Result>>(() => Promise.resolve({ ok: true }));
  // Simulate a browser refusing navigation after the durable receipt.
  const assign = vi.fn(() => {
    throw new Error('navigation interrupted');
  });
  const output = ts.transpileModule(readFileSync(new URL(surface[1], import.meta.url), 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
  const exports: Record<
    string,
    (props: {
      requestId: string;
      conversationId: string;
      senderName: string;
      claimDecision?: () => boolean;
    }) => ReactNode
  > = {};
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    react: {
      useState(initial: unknown) {
        const i = cursor++;
        if (!(i in state)) state[i] = initial;
        return [
          state[i],
          (next: unknown) => {
            state[i] = next;
          },
        ];
      },
      useRef(initial: unknown) {
        const i = cursor++;
        if (!(i in state)) state[i] = { current: initial };
        return state[i];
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
    '@/i18n/client': { useT: () => (key: string) => key },
    '../messaging-actions': { acceptMessageRequest: accept, declineMessageRequest: decline },
    '../confirmed-request-destination': { confirmedRequestDestination },
  };
  const load = compileFunction(output, ['exports', 'require', 'window']) as (
    target: typeof exports,
    require: (id: string) => unknown,
    window: { location: { assign: typeof assign } },
  ) => void;
  load(
    exports,
    (id: string) => {
      if (!(id in deps)) throw new Error('Unexpected dependency ' + id);
      return deps[id];
    },
    { location: { assign } },
  );
  function render() {
    cursor = 0;
    const tree = nodes(
      exports[surface[0]]!({
        requestId: 'own-request',
        conversationId: 'own-chat',
        senderName: 'Sender',
        claimDecision,
      }),
    );
    const button = (label: string) =>
      tree.find((n) => n.type === 'button' && n.props.children === label)?.props;
    return {
      button,
      buttons: tree.filter((n) => n.type === 'button'),
      link: (label: string) =>
        tree.find((n) => n.type === 'a' && n.props.children === label)?.props,
      hasText: (label: string) => tree.some((n) => n.props.children === label),
      click: async (label: string) => {
        const action = button(label);
        expect(action).toBeDefined();
        action?.onClick?.();
        await pending;
      },
    };
  }
  return { render, accept, decline, assign };
}
for (const surface of surfaces) {
  it(surface[0] + ' leaves only the confirmed fresh destination after decline', async () => {
    const f = mount(surface);
    await f.render().click('messages.decline');
    await f.render().click(surface[2]);
    expect(f.decline).toHaveBeenCalledExactlyOnceWith('own-request');
    expect(f.assign).toHaveBeenCalledExactlyOnceWith(surface[3]);
    expect(f.render().link('common.continue')?.href).toBe(surface[3]);
    expect(f.render().buttons).toHaveLength(0);
    expect(f.accept).not.toHaveBeenCalled();
  });
  it(surface[0] + ' cannot replay an uncertain decline or accept instead', async () => {
    const f = mount(surface);
    f.decline.mockResolvedValueOnce({ ok: false, code: 'DECLINE_UNCONFIRMED' });
    await f.render().click('messages.decline');
    await f.render().click(surface[2]);
    expect(f.render().hasText('messages.declineUnconfirmed')).toBe(true);
    expect(f.render().link('messages.reloadRequests')?.href).toBe('/messages/requests');
    expect(f.render().buttons.every((b) => b.props.disabled)).toBe(true);
    await f.render().click(surface[2]);
    expect(f.decline).toHaveBeenCalledTimes(1);
    expect(f.accept).not.toHaveBeenCalled();
    expect(f.assign).not.toHaveBeenCalled();
  });
}

for (const surface of surfaces) {
  it(
    surface[0] +
      ' reconciles an unconfirmed acceptance or opposite-action conflict via the owned tray, never a false conversation',
    async () => {
      const f = mount(surface);
      f.accept.mockResolvedValueOnce({ ok: false, code: 'ACCEPTANCE_UNCONFIRMED' });
      await f.render().click('messages.acceptReply');
      expect(f.render().hasText('messages.acceptUnconfirmed')).toBe(true);
      expect(f.render().link('messages.reloadRequests')?.href).toBe('/messages/requests');
      expect(f.render().buttons.every((button) => button.props.disabled)).toBe(true);
      await f.render().click('messages.acceptReply');
      await f.render().click('messages.decline');
      await f.render().click(surface[2]);
      expect(f.accept).toHaveBeenCalledTimes(1);
      expect(f.decline).not.toHaveBeenCalled();
      expect(f.assign).not.toHaveBeenCalled();
    },
  );
}

it('actual request-row single accept/decline dispatch obeys the shared synchronous tray interlock', async () => {
  const claim = vi.fn(() => false);
  const f = mount(surfaces[0], claim);
  await f.render().click('messages.acceptReply');
  await f.render().click('messages.decline');
  await f.render().click(surfaces[0][2]);
  expect(claim).toHaveBeenCalledTimes(2);
  expect(f.accept).not.toHaveBeenCalled();
  expect(f.decline).not.toHaveBeenCalled();
  expect(f.assign).not.toHaveBeenCalled();
});
