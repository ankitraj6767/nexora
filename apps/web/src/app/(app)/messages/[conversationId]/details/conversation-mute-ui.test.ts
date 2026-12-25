import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import ts from 'typescript';
import { afterEach, expect, it, vi } from 'vitest';

type Settings = typeof import('./ConversationSettings').ConversationSettings;
type Props = {
  children?: ReactNode;
  role?: string;
  disabled?: boolean;
  'aria-pressed'?: boolean;
  'aria-disabled'?: boolean;
  href?: string;
  auto?: boolean;
  dateTime?: string;
  onClick?: () => void;
};
function nodes(node: ReactNode): ReactElement<Props>[] {
  return isValidElement<Props>(node)
    ? [node, ...Children.toArray(node.props.children).flatMap(nodes)]
    : [];
}
const chat = '0191bedb-95c0-7000-8000-000000000001';
const viewer = '0191bedb-95c0-7000-8000-000000000002';
const now = '2026-12-25T12:00:00Z';
const until = '2026-12-25T13:00:00Z';
const output = ts.transpileModule(
  readFileSync(new URL('./ConversationSettings.tsx', import.meta.url), 'utf8'),
  {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
type Result = {
  ok: boolean;
  code?: string;
  muted?: boolean;
  mutedUntil?: string | null;
  notificationLevel?: string;
};
function mount() {
  let cursor = 0;
  let pending: Promise<void> | undefined;
  let previousDeps: unknown[] | undefined;
  let cleanup: (() => void) | undefined;
  const slots: unknown[] = [];
  const setMuted = vi.fn<(id: string, duration: string | null, viewer: string) => Promise<Result>>(
    (_id, duration) =>
      Promise.resolve(
        duration
          ? { ok: true, muted: true, mutedUntil: until }
          : { ok: true, muted: false, mutedUntil: null },
      ),
  );
  const setNotificationLevel = vi.fn<
    (id: string, level: string, viewer: string) => Promise<Result>
  >((_id, level) => Promise.resolve({ ok: true, notificationLevel: level }));
  const readConversationSettings = vi.fn<(id: string, viewer: string) => Promise<Result>>(() =>
    Promise.resolve({ ok: true, muted: false, mutedUntil: null }),
  );
  function ReceiptFixture() {
    return null;
  }
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    react: {
      useState(initial: unknown) {
        const i = cursor++;
        if (!(i in slots)) slots[i] = initial;
        return [
          slots[i],
          (next: unknown) => {
            slots[i] = next;
          },
        ];
      },
      useRef(initial: unknown) {
        const i = cursor++;
        if (!(i in slots)) slots[i] = { current: initial };
        return slots[i];
      },
      useTransition: () => [
        Boolean(pending),
        (action: () => Promise<void>) => {
          pending = action().finally(() => {
            pending = undefined;
          });
        },
      ],
      useEffect: (effect: () => void | (() => void), next: unknown[]) => {
        if (!previousDeps || next.some((item, i) => item !== previousDeps?.[i])) {
          cleanup?.();
          previousDeps = next;
          const result = effect();
          cleanup = typeof result === 'function' ? result : undefined;
        }
      },
    },
    '../../messaging-actions': {
      setMuted,
      setNotificationLevel,
      readConversationSettings,
      leaveConversation: vi.fn(),
    },
    '@/i18n/client': { useT: () => (key: string) => key },
    '@/lib/format': { absoluteTime: (value: string) => value },
    './GroupReceiptLink': { GroupReceiptLink: ReceiptFixture },
  };
  const exports = {} as { ConversationSettings: Settings };
  const load = compileFunction(output, ['exports', 'require']) as (
    target: typeof exports,
    require: (name: string) => unknown,
  ) => void;
  load(exports, (key) => {
    if (!(key in deps)) throw Error('Unexpected settings fixture dependency ' + key);
    return deps[key];
  });
  function render() {
    cursor = 0;
    const tree = nodes(
      exports.ConversationSettings({
        conversationId: chat,
        viewerId: viewer,
        muted: false,
        notificationLevel: 'ALL',
        isGroup: true,
        isAdmin: false,
        otherCount: 1,
      }),
    );
    const button = (label: string) =>
      tree.find((item) => item.type === 'button' && item.props.children === label)?.props;
    return {
      button,
      radios: tree.filter((item) => item.props.role === 'radio').map((item) => item.props),
      time: tree.find((item) => item.type === 'time')?.props,
      receipt: tree.find((item) => item.type === ReceiptFixture)?.props,
      hasText: (label: string) => tree.some((item) => item.props.children === label),
    };
  }
  return {
    render,
    setMuted,
    setNotificationLevel,
    readConversationSettings,
    settle: () => pending,
    dispose: () => cleanup?.(),
  };
}
afterEach(() => vi.useRealTimers());

it('opening mute duration does not write; exact receipt controls state and actual-clock GET expires without another write', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(now));
  const f = mount();
  try {
    f.render().button('messages.mute')!.onClick!();
    expect(f.setMuted).not.toHaveBeenCalled();
    const choose = f.render().button('messages.muteOneHour')!.onClick!;
    choose();
    choose();
    expect(f.render().button('messages.mute')?.['aria-pressed']).toBe(false);
    await f.settle();
    expect(f.setMuted).toHaveBeenCalledExactlyOnceWith(chat, 'HOUR', viewer);
    expect(f.render().button('messages.unmuteConversation')?.['aria-pressed']).toBe(true);
    expect(f.render().time?.dateTime).toBe(until);
    expect(f.readConversationSettings).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3600000 + 250);
    expect(f.readConversationSettings).toHaveBeenCalledExactlyOnceWith(chat, viewer);
    expect(f.setMuted).toHaveBeenCalledTimes(1);
    expect(f.render().button('messages.mute')?.['aria-pressed']).toBe(false);
    expect(f.render().time).toBeUndefined();
  } finally {
    f.dispose();
  }
});

it('explicit unmute has a null-duration receipt, never a hidden repeat', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(now));
  const f = mount();
  try {
    f.render().button('messages.mute')!.onClick!();
    f.render().button('messages.muteOneDay')!.onClick!();
    await f.settle();
    f.render().button('messages.unmuteConversation')!.onClick!();
    await f.settle();
    expect(f.setMuted.mock.calls).toEqual([
      [chat, 'DAY', viewer],
      [chat, null, viewer],
    ]);
    expect(f.render().button('messages.mute')?.['aria-pressed']).toBe(false);
  } finally {
    f.dispose();
  }
});

it('uncertain mute never pre-confirms or replays; unrelated own notification level is still operable', async () => {
  const f = mount();
  f.setMuted.mockResolvedValueOnce({ ok: false, code: 'CONVERSATION_SETTING_UNCONFIRMED' });
  f.render().button('messages.mute')!.onClick!();
  const choose = f.render().button('messages.muteOneWeek')!.onClick!;
  choose();
  await f.settle();
  choose();
  expect(f.setMuted).toHaveBeenCalledExactlyOnceWith(chat, 'WEEK', viewer);
  expect(f.render().button('messages.mute')?.disabled).toBe(true);
  expect(f.render().button('messages.mute')?.['aria-pressed']).toBe(false);
  expect(f.render().hasText('messages.muteUnconfirmed')).toBe(true);
  expect(f.render().receipt).toMatchObject({ href: '/messages/' + chat + '/details', auto: false });
  expect(f.render().radios.every((radio) => !radio['aria-disabled'])).toBe(true);
  f.render().radios[1]!.onClick!();
  await f.settle();
  expect(f.setNotificationLevel).toHaveBeenCalledExactlyOnceWith(chat, 'MENTIONS', viewer);
  expect(f.setMuted).toHaveBeenCalledTimes(1);
  f.dispose();
});
