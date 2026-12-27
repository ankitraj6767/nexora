import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { Children, isValidElement, type ReactNode, type ReactElement } from 'react';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';

type Composer = typeof import('./MessageComposer').MessageComposer;
type Props = {
  children?: ReactNode;
  disabled?: boolean;
  value?: string;
  onChange?: (event: { currentTarget: { value: string } }) => void;
  onClick?: () => void;
  onActiveChange?: (active: boolean) => void;
  mode?: 'document' | 'video';
  allowSelection?: () => boolean;
  onSubmit?: (event: { preventDefault: () => void }) => void;
};
function nodes(node: ReactNode): ReactElement<Props>[] {
  return isValidElement<Props>(node)
    ? [node, ...Children.toArray(node.props.children).flatMap(nodes)]
    : [];
}
function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  let reject: (reason: Error) => void = () => {};
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
async function settle() {
  for (let i = 0; i < 12; i += 1) await Promise.resolve();
}
const output = ts.transpileModule(
  readFileSync(new URL('./MessageComposer.tsx', import.meta.url), 'utf8'),
  {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
type Result = { ok: boolean; code?: string };
function mount() {
  let cursor = 0;
  const slots: unknown[] = [];
  const sendMessage = vi.fn<(...args: unknown[]) => Promise<Result>>();
  const checkSentMessage = vi.fn<(...args: unknown[]) => Promise<Result>>();
  const retryKeyedMessage = vi.fn<(...args: unknown[]) => Promise<Result>>();
  const readKeyedMessageReplay = vi.fn<(...args: unknown[]) => Promise<boolean>>();
  const refresh = vi.fn();
  const track = vi.fn();
  const placeholder = () => null;
  const documentPlaceholder = () => null;
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    react: {
      useState(initial: unknown) {
        const i = cursor++;
        if (!(i in slots)) slots[i] = initial;
        return [
          slots[i],
          (value: unknown) => {
            slots[i] =
              typeof value === 'function'
                ? (value as (previous: unknown) => unknown)(slots[i])
                : value;
          },
        ];
      },
      useRef(initial: unknown) {
        const i = cursor++;
        if (!(i in slots)) slots[i] = { current: initial };
        return slots[i];
      },
      useLayoutEffect: () => {},
      // If useTransition ever reappears, reproduce the exact CI bug: a global transition never settles.
      useTransition: () => [true, (action: () => Promise<void>) => void action()],
    },
    'next/navigation': { useRouter: () => ({ refresh }) },
    '@/i18n/client': { useT: () => (key: string) => key },
    '../messaging-actions': {
      sendMessage,
      checkSentMessage,
      retryKeyedMessage,
      readKeyedMessageReplay,
      startTyping: vi.fn(() => Promise.resolve()),
    },
    '../../AttachmentTray': { AttachmentTray: placeholder },
    '../../useAttachments': {
      useAttachments: () => ({
        ready: [],
        items: [],
        busy: false,
        failed: false,
        forgetSent: vi.fn(),
      }),
    },
    '../../media-actions': { setMediaAltText: vi.fn() },
    '@/lib/upload-client': { ACCEPTED_IMAGE_TYPES: ['image/png'] },
    './VoiceNoteRecorder': { VoiceNoteRecorder: placeholder },
    './DocumentAttachment': { DocumentAttachment: documentPlaceholder },
    './ConfirmedMessageProjection': {
      useConfirmedMessageProjection: () => ({ accept: () => false }),
    },
    './message-send-key': { isMessageSendKey: vi.fn() },
    '../../composer/GifPicker': { GifPicker: placeholder },
    '@/lib/message-attachments': { messageAttachmentSlots: () => 1 },
    '../../../_analytics/AnalyticsProvider': { useAnalytics: () => ({ track }) },
    '../../../_connectivity/ConnectivityProvider': { useConnectivity: () => ({ online: true }) },
  };
  const exports = {} as { MessageComposer: Composer };
  const load = compileFunction(output, ['exports', 'require']) as (
    target: typeof exports,
    require: (name: string) => unknown,
  ) => void;
  load(exports, (key) => {
    if (!(key in deps)) throw Error('Unexpected synthetic composer dependency ' + key);
    return deps[key];
  });
  function render() {
    cursor = 0;
    const tree = nodes(
      exports.MessageComposer({
        viewerId: 'viewer',
        conversationId: 'chat',
        document: { allowedTypes: ['text/plain'], maxBytes: 1024 },
        video: true,
      }),
    );
    const body = tree.find((item) => item.type === 'textarea')?.props;
    const button = (label: string) =>
      tree.find((item) => item.type === 'button' && item.props.children === label)?.props;
    return {
      body,
      button,
      document: tree.find(
        (item) => item.type === documentPlaceholder && item.props.mode !== 'video',
      )?.props,
      video: tree.find((item) => item.type === documentPlaceholder && item.props.mode === 'video')
        ?.props,
      fill: (value: string) => body?.onChange?.({ currentTarget: { value } }),
      submit: () =>
        tree.find((item) => item.type === 'form')?.props.onSubmit?.({ preventDefault: vi.fn() }),
    };
  }
  return {
    render,
    sendMessage,
    checkSentMessage,
    retryKeyedMessage,
    readKeyedMessageReplay,
    refresh,
    track,
  };
}

it('lost receipt unlocks explicit read-only review while optional capability/Flight is still pending, with no duplicate write', async () => {
  const f = mount();
  const send = deferred<Result>();
  const capability = deferred<boolean>();
  const check = deferred<Result>();
  f.sendMessage.mockReturnValueOnce(send.promise);
  f.readKeyedMessageReplay.mockReturnValueOnce(capability.promise);
  f.checkSentMessage.mockReturnValueOnce(check.promise);
  f.render().fill('original');
  const submit = f.render().submit;
  submit();
  submit();
  await settle();
  expect(f.sendMessage).toHaveBeenCalledTimes(1);
  expect(f.render().button('common.sending')?.disabled).toBe(true);
  send.reject(new Error('lost receipt'));
  await settle();
  expect(f.render().body?.value).toBe('original');
  expect(f.render().button('common.send')?.disabled).toBe(true);
  expect(f.render().button('messages.checkSentMessage')?.disabled).toBe(false);
  expect(f.render().button('messages.retrySameMessage')).toBeUndefined();
  const review = f.render().button('messages.checkSentMessage')?.onClick;
  review?.();
  review?.();
  expect(f.checkSentMessage).toHaveBeenCalledExactlyOnceWith(...f.sendMessage.mock.calls[0]!);
  expect(f.render().button('messages.checkSentMessage')?.disabled).toBe(true);
  f.render().fill('later unsent draft');
  check.resolve({ ok: true });
  await settle();
  expect(f.render().body?.value).toBe('later unsent draft');
  expect(f.render().button('messages.checkSentMessage')).toBeUndefined();
  expect(f.render().button('common.send')?.disabled).toBe(false);
  capability.resolve(true);
  await settle();
  expect(f.render().button('messages.retrySameMessage')).toBeUndefined();
  expect(f.sendMessage).toHaveBeenCalledTimes(1);
  expect(f.retryKeyedMessage).not.toHaveBeenCalled();
  expect(f.refresh).toHaveBeenCalledTimes(1);
  expect(f.track).not.toHaveBeenCalled();
});

it('only the explicit confirmed capability allows an exact same-key retry; conflict retires it and leaves review usable', async () => {
  const f = mount();
  f.sendMessage.mockResolvedValueOnce({ ok: false, code: 'MESSAGE_WRITE_UNCONFIRMED' });
  f.readKeyedMessageReplay.mockResolvedValueOnce(true);
  const retry = deferred<Result>();
  f.retryKeyedMessage.mockReturnValueOnce(retry.promise);
  f.render().fill('original');
  f.render().submit();
  await settle();
  expect(f.render().button('messages.retrySameMessage')?.disabled).toBe(false);
  const repeat = f.render().button('messages.retrySameMessage')?.onClick;
  repeat?.();
  repeat?.();
  expect(f.retryKeyedMessage).toHaveBeenCalledExactlyOnceWith(...f.sendMessage.mock.calls[0]!);
  retry.resolve({ ok: false, code: 'MESSAGE_REPLAY_CONFLICT' });
  await settle();
  expect(f.render().button('messages.retrySameMessage')).toBeUndefined();
  expect(f.render().button('messages.checkSentMessage')?.disabled).toBe(false);
  expect(f.render().body?.value).toBe('original');
  expect(f.sendMessage).toHaveBeenCalledTimes(1);
});

it('a failed read releases only its own operation and keeps an immutable reviewable receipt', async () => {
  const f = mount();
  f.sendMessage.mockResolvedValueOnce({ ok: false, code: 'MESSAGE_WRITE_UNCONFIRMED' });
  f.readKeyedMessageReplay.mockResolvedValueOnce(false);
  f.checkSentMessage.mockRejectedValueOnce(new Error('read failed'));
  f.render().fill('original');
  f.render().submit();
  await settle();
  f.render().button('messages.checkSentMessage')?.onClick?.();
  await settle();
  expect(f.render().button('messages.checkSentMessage')?.disabled).toBe(false);
  expect(f.render().body?.value).toBe('original');
  expect(f.render().button('common.send')?.disabled).toBe(true);
  expect(f.sendMessage).toHaveBeenCalledTimes(1);
  expect(f.retryKeyedMessage).not.toHaveBeenCalled();
});

it('selected document synchronously locks other send actions without losing the text draft', async () => {
  const f = mount();
  f.render().fill('unrelated draft');
  f.render().document?.onActiveChange?.(true);
  expect(f.render().button('common.send')?.disabled).toBe(true);
  f.render().submit();
  await settle();
  expect(f.sendMessage).not.toHaveBeenCalled();
  expect(f.render().body?.value).toBe('unrelated draft');
  f.render().document?.onActiveChange?.(false);
  expect(f.render().button('common.send')?.disabled).toBe(false);
  expect(f.render().body?.value).toBe('unrelated draft');
  expect(f.sendMessage).not.toHaveBeenCalled();
});

it('standalone video locks document and text until selection is retired; no mixed mutation', () => {
  const f = mount();
  f.render().fill('retained text');
  f.render().video?.onActiveChange?.(true);
  expect(f.render().button('common.send')?.disabled).toBe(true);
  expect(f.render().document?.allowSelection?.()).toBe(false);
  f.render().submit();
  expect(f.sendMessage).not.toHaveBeenCalled();
  expect(f.render().body?.value).toBe('retained text');
  f.render().video?.onActiveChange?.(false);
  expect(f.render().button('common.send')?.disabled).toBe(false);
});
