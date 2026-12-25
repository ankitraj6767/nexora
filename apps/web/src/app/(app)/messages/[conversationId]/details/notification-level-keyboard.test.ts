import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';

type Settings = typeof import('./ConversationSettings').ConversationSettings;
type Level = Parameters<Settings>[0]['notificationLevel'];
type ActionResult = { ok: boolean; error?: string; code?: string; notificationLevel?: Level };
type KeyEvent = {
  key: string;
  currentTarget: {
    closest: (selector: string) => {
      querySelectorAll: (selector: string) => { focus: () => void }[];
    } | null;
  };
  preventDefault: () => void;
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  repeat?: boolean;
};
type Props = {
  children?: ReactNode;
  role?: string;
  tabIndex?: number;
  'aria-checked'?: boolean;
  'aria-disabled'?: boolean;
  onClick?: () => void;
  onKeyDown?: (event: KeyEvent) => void;
};

const { outputText } = ts.transpileModule(
  readFileSync(new URL('./ConversationSettings.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'ConversationSettings.tsx',
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
);
const load = compileFunction(outputText, ['exports', 'require']) as (
  exports: { ConversationSettings: Settings },
  dependency: (specifier: string) => unknown,
) => void;

function elements(node: ReactNode): ReactElement<Props>[] {
  if (!isValidElement<Props>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(elements)];
}

function setup() {
  const slots: unknown[] = [];
  let slotIndex = 0;
  let pending: Promise<void> | undefined;
  const refresh = vi.fn();
  const setNotificationLevel = vi.fn<
    (room: string, level: Level, viewer: string) => Promise<ActionResult>
  >((_room, level) => Promise.resolve({ ok: true, notificationLevel: level }));
  const setMuted = vi.fn();
  const leaveConversation = vi.fn();
  const targets = Array.from({ length: 3 }, () => ({ focus: vi.fn() }));
  const dependencies: Record<string, unknown> = {
    react: {
      useState: (initial: unknown) => {
        const index = slotIndex++;
        if (!(index in slots)) slots[index] = initial;
        return [
          slots[index],
          (value: unknown) => {
            slots[index] = value;
          },
        ];
      },
      useRef: (current: unknown) => {
        const index = slotIndex++;
        if (!(index in slots)) slots[index] = { current };
        return slots[index];
      },
      useEffect: () => undefined,
      useTransition: () => [
        Boolean(pending),
        (action: () => Promise<void>) => {
          pending = action().finally(() => {
            pending = undefined;
          });
        },
      ],
    },
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/navigation': { useRouter: () => ({ refresh }) },
    '@/i18n/client': { useT: () => (key: string) => key },
    '@/lib/format': { absoluteTime: () => 'Not used by this fixture' },
    './GroupReceiptLink': { GroupReceiptLink: () => null },
    '../../messaging-actions': {
      leaveConversation,
      setMuted,
      setNotificationLevel,
      readConversationSettings: vi.fn(),
    },
  };
  const compiled = {} as { ConversationSettings: Settings };
  load(compiled, (key) => {
    if (!(key in dependencies)) throw new Error(`Unexpected dependency: ${key}`);
    return dependencies[key];
  });
  return {
    targets,
    setNotificationLevel,
    refresh,
    setMuted,
    leaveConversation,
    async settle() {
      await pending;
    },
    render(notificationLevel: Level) {
      slotIndex = 0;
      const nodes = elements(
        compiled.ConversationSettings({
          conversationId: 'fixture-room',
          viewerId: 'fixture-viewer',
          muted: false,
          notificationLevel,
          isGroup: true,
          isAdmin: false,
          otherCount: 1,
        }),
      );
      const radios = nodes.filter(({ props }) => props.role === 'radio').map(({ props }) => props);
      function press(index: number, key: string, modifiers: Partial<KeyEvent> = {}) {
        const preventDefault = vi.fn();
        radios[index]?.onKeyDown?.({
          key,
          currentTarget: {
            closest: (selector: string) =>
              selector === '[role="radiogroup"]' ? { querySelectorAll: () => targets } : null,
          },
          preventDefault,
          ...modifiers,
        });
        return preventDefault;
      }
      return { radios, press, error: nodes.find(({ props }) => props.role === 'alert')?.props };
    },
  };
}

describe('conversation notification level keyboard controls', () => {
  it('exposes one tab stop, on the actually confirmed level', () => {
    const fixture = setup();
    const { radios } = fixture.render('MENTIONS');
    expect(radios.map((radio) => radio.tabIndex)).toEqual([-1, 0, -1]);
    expect(radios.map((radio) => radio['aria-checked'])).toEqual([false, true, false]);
    expect(fixture.setNotificationLevel).not.toHaveBeenCalled();
  });

  it('arrows focus and request the next choice but never pre-confirm it', async () => {
    const fixture = setup();
    const { press } = fixture.render('ALL');
    const consumed = press(0, 'ArrowDown');
    expect(consumed).toHaveBeenCalledOnce();
    expect(fixture.targets[1]?.focus).toHaveBeenCalledOnce();
    expect(fixture.setNotificationLevel).toHaveBeenCalledExactlyOnceWith(
      'fixture-room',
      'MENTIONS',
      'fixture-viewer',
    );
    expect(fixture.render('ALL').radios.map((radio) => radio['aria-checked'])).toEqual([
      true,
      false,
      false,
    ]);
    await fixture.settle();
    expect(fixture.refresh).not.toHaveBeenCalled();
    expect(fixture.render('ALL').radios.map((radio) => radio['aria-checked'])).toEqual([
      false,
      true,
      false,
    ]);
    expect(fixture.render('MENTIONS').radios.map((radio) => radio['aria-checked'])).toEqual([
      false,
      true,
      false,
    ]);
    expect(fixture.setMuted).not.toHaveBeenCalled();
    expect(fixture.leaveConversation).not.toHaveBeenCalled();
  });

  it('wraps right and left, and leaves Tab, built-in activation and shortcuts alone', async () => {
    const fixture = setup();
    let control = fixture.render('NONE');
    for (const key of ['Tab', ' ', 'Enter', 'Escape'])
      expect(control.press(2, key)).not.toHaveBeenCalled();
    expect(control.press(2, 'ArrowRight', { altKey: true })).not.toHaveBeenCalled();
    expect(control.press(2, 'ArrowRight', { repeat: true })).toHaveBeenCalledOnce();
    expect(fixture.setNotificationLevel).not.toHaveBeenCalled();
    control.press(2, 'ArrowRight');
    await fixture.settle();
    expect(fixture.targets[0]?.focus).toHaveBeenCalledOnce();
    control = fixture.render('ALL');
    control.press(0, 'ArrowLeft');
    await fixture.settle();
    expect(fixture.targets[2]?.focus).toHaveBeenCalledOnce();
    fixture.render('NONE').press(2, 'ArrowUp');
    await fixture.settle();
    expect(fixture.targets[1]?.focus).toHaveBeenCalledOnce();
    expect(fixture.setNotificationLevel.mock.calls).toEqual([
      ['fixture-room', 'ALL', 'fixture-viewer'],
      ['fixture-room', 'NONE', 'fixture-viewer'],
      ['fixture-room', 'MENTIONS', 'fixture-viewer'],
    ]);
  });

  it('sends one deliberate choice across pointer and key before render, then reports refusal', async () => {
    const fixture = setup();
    let resolve!: (value: ActionResult) => void;
    fixture.setNotificationLevel.mockReturnValueOnce(
      new Promise((settle) => {
        resolve = settle;
      }),
    );
    const previous = fixture.render('ALL');
    previous.radios[2]?.onClick?.();
    previous.press(0, 'ArrowDown');
    previous.radios[1]?.onClick?.();
    expect(fixture.setNotificationLevel).toHaveBeenCalledExactlyOnceWith(
      'fixture-room',
      'NONE',
      'fixture-viewer',
    );
    expect(fixture.render('ALL').radios.map((radio) => radio['aria-disabled'])).toEqual([
      true,
      true,
      true,
    ]);
    resolve({ ok: false, error: 'Not saved' });
    await fixture.settle();
    const refused = fixture.render('ALL');
    expect(refused.radios[0]?.['aria-checked']).toBe(true);
    expect(refused.error?.children).toBe('Not saved');
    expect(fixture.refresh).not.toHaveBeenCalled();
    refused.radios[1]?.onClick?.();
    await fixture.settle();
    expect(fixture.setNotificationLevel).toHaveBeenLastCalledWith(
      'fixture-room',
      'MENTIONS',
      'fixture-viewer',
    );
  });

  it('does not write when the existing selected option is intentionally clicked', () => {
    const fixture = setup();
    fixture.render('ALL').radios[0]?.onClick?.();
    expect(fixture.setNotificationLevel).not.toHaveBeenCalled();
  });
});

it('locks an ambiguous notification write without pre-confirming or replay; mute remains independent', async () => {
  const fixture = setup();
  fixture.setNotificationLevel.mockResolvedValueOnce({
    ok: false,
    code: 'CONVERSATION_SETTING_UNCONFIRMED',
  });
  const previous = fixture.render('ALL');
  previous.radios[2]?.onClick?.();
  await fixture.settle();
  const reviewing = fixture.render('ALL');
  expect(reviewing.radios.map((radio) => radio['aria-checked'])).toEqual([true, false, false]);
  expect(reviewing.radios.map((radio) => radio['aria-disabled'])).toEqual([true, true, true]);
  reviewing.radios[2]?.onClick?.();
  reviewing.press(0, 'ArrowDown');
  expect(fixture.setNotificationLevel).toHaveBeenCalledExactlyOnceWith(
    'fixture-room',
    'NONE',
    'fixture-viewer',
  );
  expect(reviewing.error?.children).toBe('messages.levelUnconfirmed');
  expect(fixture.setMuted).not.toHaveBeenCalled();
});
