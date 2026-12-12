import { expect, it } from 'vitest';
import { isMessageSendKey } from './message-send-key';

it.each([
  ['ordinary Enter', 'Enter', false, false, 13, false, true],
  ['ordinary Enter without a legacy code', 'Enter', false, false, 0, false, true],
  ['Shift+Enter', 'Enter', true, false, 13, false, false],
  ['active composition', 'Enter', false, false, 13, true, false],
  ['native composition flag', 'Enter', false, true, 13, false, false],
  ['legacy Enter after compositionend', 'Enter', false, false, 229, false, false],
  ['non-Enter', 'Escape', false, false, 27, false, false],
] as const)(
  'checks the shortcut for %s',
  (_, key, shiftKey, isComposing, keyCode, active, expected) => {
    expect(isMessageSendKey({ key, shiftKey, nativeEvent: { isComposing, keyCode } }, active)).toBe(
      expected,
    );
  },
);

it('does not swallow the next ordinary Enter after the legacy composition key', () => {
  const enter = { key: 'Enter', shiftKey: false };
  expect(
    isMessageSendKey({ ...enter, nativeEvent: { isComposing: false, keyCode: 229 } }, false),
  ).toBe(false);
  expect(
    isMessageSendKey({ ...enter, nativeEvent: { isComposing: false, keyCode: 13 } }, false),
  ).toBe(true);
});
