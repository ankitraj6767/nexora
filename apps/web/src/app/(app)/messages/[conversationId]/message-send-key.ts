/** Enter is a shortcut only when it is not committing an input method's text. */
export function isMessageSendKey(
  event: {
    key: string;
    shiftKey: boolean;
    nativeEvent: Pick<KeyboardEvent, 'isComposing' | 'keyCode'>;
  },
  compositionActive: boolean,
): boolean {
  if (event.key !== 'Enter' || event.shiftKey) return false;

  // Legacy WebKit can end composition before the confirming Enter. That key reports
  // isComposing=false but still carries keyCode 229 (WebKit Bug 324380).
  const { isComposing, keyCode } = event.nativeEvent;
  return !compositionActive && !isComposing && keyCode !== 229;
}
