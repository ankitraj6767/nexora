import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import { settleEventInvite } from '@/lib/event-invite-settlement';
import type { EventInviteScope } from '@/app/(app)/events/event-actions';

type Props = {
  children?: ReactNode;
  className?: string;
  role?: string;
  type?: string;
  checked?: boolean;
  disabled?: boolean;
  onClick?: () => void;
  onChange?: (event: { target: { value: string } }) => void;
};
type Panel = typeof import('./InvitePanel').InvitePanel;
const actor = 'fixture-actor',
  host = 'fixture-host',
  eventId = 'fixture-event';
const first = '11111111-1111-4111-8111-111111111111',
  second = '22222222-2222-4222-8222-222222222222';
const candidates = [
  { userId: first, handle: 'first', displayName: 'First' },
  { userId: second, handle: 'second', displayName: 'Second' },
];
function nodes(node: ReactNode): ReactElement<Props>[] {
  if (!isValidElement<Props>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(nodes)];
}
const code = ts.transpileModule(
  readFileSync(new URL('./InvitePanel.tsx', import.meta.url), 'utf8'),
  {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
function mount(result: {
  ok: boolean;
  receipt?: { sent: number; skipped: number };
  unconfirmed?: true;
}) {
  const states: unknown[] = [];
  let index = 0,
    active = actor;
  const inviteToEvent = vi.fn<(scope: EventInviteScope, ids: string[]) => Promise<typeof result>>(
    () => Promise.resolve(result),
  );
  const deps: Record<string, unknown> = {
    react: {
      useState: (initial: unknown) => {
        const slot = index++;
        if (!(slot in states)) states[slot] = initial;
        return [
          states[slot],
          (next: unknown) => {
            states[slot] =
              typeof next === 'function' ? (next as (v: unknown) => unknown)(states[slot]) : next;
          },
        ];
      },
      useRef: (current: unknown) => {
        const slot = index++;
        if (!(slot in states)) states[slot] = { current };
        return states[slot];
      },
      useEffect: (effect: () => void) => effect(),
      useMemo: (get: () => unknown) => get(),
    },
    'react/jsx-runtime': { jsx, jsxs, Fragment },
    '@nexora/design-tokens': { brand: { name: 'Fixture' } },
    '@/i18n/client': { useT: () => String },
    '@/app/_post/reactions': { useReactionViewer: () => active },
    '@/lib/event-invite-settlement': { settleEventInvite },
    '@/app/(app)/events/event-actions': { inviteToEvent },
  };
  const exports = {} as { InvitePanel: Panel };
  (
    compileFunction(code, ['exports', 'require']) as (
      mod: typeof exports,
      require: (key: string) => unknown,
    ) => void
  )(exports, (key) => {
    if (!(key in deps)) throw Error('Unexpected invite fixture ' + key);
    return deps[key];
  });
  return {
    inviteToEvent,
    retire: () => {
      active = 'other';
    },
    render(current = candidates) {
      index = 0;
      const all = nodes(
        exports.InvitePanel({
          eventId,
          expectedHostId: host,
          viewerId: actor,
          candidates: current,
        }),
      );
      const boxes = all.filter(({ type, props }) => type === 'input' && props.type === 'checkbox');
      const search = all.find(
        ({ type, props }) => type === 'input' && props.type === 'search',
      )?.props;
      const button = all.find(
        ({ type, props }) => type === 'button' && props.className === 'nx-btn-primary',
      )?.props;
      return {
        checked: boxes.map((b) => b.props.checked),
        disabled: !button || !!button.disabled,
        choose: (i: number) => boxes[i]?.props.onChange?.({ target: { value: '' } }),
        search: (value: string) => search?.onChange?.({ target: { value } }),
        error: all.find(({ props }) => props.role === 'alert')?.props.children,
        clear: () =>
          all
            .find(
              ({ type, props }) =>
                type === 'button' && props.children === 'events.invite.clearSelection',
            )
            ?.props.onClick?.(),
        send: async () => {
          button?.onClick?.();
          for (let i = 0; i < 12; i++) await Promise.resolve();
        },
      };
    },
  };
}

it('selection persists independently of search; exact aggregate confirmation clears draft and stale handler cannot resend', async () => {
  const f = mount({ ok: true, receipt: { sent: 1, skipped: 1 } });
  f.render().choose(0);
  f.render().choose(1);
  f.render().search('second');
  expect(f.render().checked).toEqual([true]);
  const before = f.render();
  await before.send();
  await before.send();
  expect(f.inviteToEvent).toHaveBeenCalledExactlyOnceWith(
    { eventId, expectedHostId: host, expectedViewerId: actor },
    [first, second],
  );
  expect(f.render().disabled).toBe(true);
});
it('unknown receipt keeps selected draft and locks all replay; changed candidates or retired owner cannot send stale choice', async () => {
  const f = mount({ ok: false, unconfirmed: true });
  f.render().choose(0);
  const attempted = f.render();
  await attempted.send();
  await attempted.send();
  expect(f.render().checked).toEqual([true, false]);
  expect(f.render().disabled).toBe(true);
  expect(f.inviteToEvent).toHaveBeenCalledTimes(1);
  const stale = mount({ ok: true, receipt: { sent: 1, skipped: 0 } });
  stale.render().choose(0);
  const old = stale.render();
  expect(stale.render([candidates[1]!]).disabled).toBe(true);
  await old.send();
  expect(stale.inviteToEvent).not.toHaveBeenCalled();
  stale.render([candidates[1]!]).clear();
  expect(stale.render([candidates[1]!]).disabled).toBe(true);
  const retired = mount({ ok: true, receipt: { sent: 1, skipped: 0 } });
  retired.render().choose(0);
  const saved = retired.render();
  retired.retire();
  expect(retired.render().disabled).toBe(true);
  await saved.send();
  expect(retired.inviteToEvent).not.toHaveBeenCalled();
});
