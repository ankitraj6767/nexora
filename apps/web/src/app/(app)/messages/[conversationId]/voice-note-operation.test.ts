import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';

type Recorder = typeof import('./VoiceNoteRecorder').VoiceNoteRecorder;
type Props = { children?: ReactNode; disabled?: boolean; onClick?: () => void; src?: string };
function nodes(node: ReactNode): ReactElement<Props>[] {
  return isValidElement<Props>(node)
    ? [node, ...Children.toArray(node.props.children).flatMap(nodes)]
    : [];
}
function includes(node: ReactNode, label: string): boolean {
  return (
    node === label ||
    Children.toArray(node).some(
      (child) =>
        child === label || (isValidElement<Props>(child) && includes(child.props.children, label)),
    )
  );
}
function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  let reject: (error: Error) => void = () => {};
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
async function settle() {
  for (let i = 0; i < 16; i += 1) await Promise.resolve();
}
const output = ts.transpileModule(
  readFileSync(new URL('./VoiceNoteRecorder.tsx', import.meta.url), 'utf8'),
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
  const effects = new Map<number, { deps: unknown[]; cleanup?: () => void }>();
  const stopTrack = vi.fn();
  const getUserMedia = vi.fn(() => Promise.resolve({ getTracks: () => [{ stop: stopTrack }] }));
  // A purely synthetic recorder and in-memory bytes; there is no microphone or provider interaction.
  class FixtureRecorder {
    static isTypeSupported() {
      return true;
    }
    state = 'inactive';
    ondataavailable?: (event: { data: Blob }) => void;
    onstop?: () => void;
    start() {
      this.state = 'recording';
    }
    stop() {
      this.state = 'inactive';
      this.ondataavailable?.({
        data: new Blob(['synthetic fixture bytes'], { type: 'audio/webm' }),
      });
      this.onstop?.();
    }
  }
  const asset = 'fixture-asset';
  const requestUploadTicket = vi.fn(() =>
    Promise.resolve({
      ok: true,
      ticket: {
        assetId: asset,
        url: 'https://synthetic.invalid/upload',
        method: 'PUT',
        headers: {},
      },
    }),
  );
  const putToStorage = vi.fn(() => ({ promise: Promise.resolve() }));
  const completeUpload = vi.fn(() => Promise.resolve({ ok: true, media: { id: asset } }));
  const discardMedia = vi.fn();
  const sendMessage = vi.fn<(...args: unknown[]) => Promise<Result>>();
  const checkSentMessage = vi.fn<(...args: unknown[]) => Promise<Result>>();
  const retryKeyedMessage = vi.fn<(...args: unknown[]) => Promise<Result>>();
  const readKeyedMessageReplay = vi.fn<(...args: unknown[]) => Promise<boolean>>();
  const track = vi.fn();
  const onSent = vi.fn();
  function effect(fn: () => void | (() => void), values: unknown[]) {
    const i = cursor++;
    const prior = effects.get(i);
    if (!prior || values.some((value, j) => value !== prior.deps[j])) {
      prior?.cleanup?.();
      const cleanup = fn();
      effects.set(i, { deps: values, ...(typeof cleanup === 'function' ? { cleanup } : {}) });
    }
  }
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
      useCallback(callback: unknown) {
        const i = cursor++;
        if (!(i in slots)) slots[i] = callback;
        return slots[i];
      },
      useEffect: effect,
      useLayoutEffect: effect,
    },
    '@/i18n/client': { useT: () => (key: string) => key },
    '@/lib/upload-client': { putToStorage },
    '../../media-actions': { completeUpload, discardMedia, requestUploadTicket },
    '../messaging-actions': {
      sendMessage,
      checkSentMessage,
      retryKeyedMessage,
      readKeyedMessageReplay,
    },
    '../../../_analytics/AnalyticsProvider': { useAnalytics: () => ({ track }) },
  };
  const exports = {} as { VoiceNoteRecorder: Recorder };
  const load = compileFunction(output, ['exports', 'require'], {
    contextExtensions: [
      {
        navigator: { mediaDevices: { getUserMedia } },
        MediaRecorder: FixtureRecorder,
        window: { setInterval: () => 1, clearInterval: vi.fn() },
        URL: { createObjectURL: () => 'blob:synthetic-recording', revokeObjectURL: vi.fn() },
      },
    ],
  }) as (target: typeof exports, require: (name: string) => unknown) => void;
  load(exports, (key) => {
    if (!(key in deps)) throw Error('Unexpected voice fixture dependency ' + key);
    return deps[key];
  });
  const allowedTypes = ['audio/webm'];
  function render() {
    cursor = 0;
    const tree = nodes(
      exports.VoiceNoteRecorder({
        viewerId: 'viewer',
        conversationId: 'chat',
        allowedTypes,
        maxSeconds: 60,
        maxBytes: 10000,
        disabled: false,
        onSent,
      }),
    );
    return {
      button: (label: string) =>
        tree.find((item) => item.type === 'button' && includes(item.props.children, label))?.props,
      preview: tree.find((item) => item.type === 'audio')?.props,
    };
  }
  async function record() {
    render(); // capability effect
    expect(render().button('messages.voiceRecord')?.disabled).toBe(false);
    render().button('messages.voiceRecord')?.onClick?.();
    await settle();
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(render().button('messages.voiceStop')).toBeDefined();
    render().button('messages.voiceStop')?.onClick?.();
    await settle();
    expect(render().preview?.src).toBe('blob:synthetic-recording');
  }
  return {
    render,
    record,
    dispose: () => effects.forEach((value) => value.cleanup?.()),
    stopTrack,
    requestUploadTicket,
    putToStorage,
    completeUpload,
    discardMedia,
    sendMessage,
    checkSentMessage,
    retryKeyedMessage,
    readKeyedMessageReplay,
    track,
    onSent,
  };
}

it('lost voice receipt retains exact uploaded asset and enables read-only review even while capability is pending', async () => {
  const f = mount();
  const sent = deferred<Result>();
  const capability = deferred<boolean>();
  const check = deferred<Result>();
  f.sendMessage.mockReturnValueOnce(sent.promise);
  f.readKeyedMessageReplay.mockReturnValueOnce(capability.promise);
  f.checkSentMessage.mockReturnValueOnce(check.promise);
  await f.record();
  expect(f.stopTrack).toHaveBeenCalledTimes(1);
  const send = f.render().button('messages.voiceSend')?.onClick;
  send?.();
  send?.();
  await settle();
  expect(f.requestUploadTicket).toHaveBeenCalledTimes(1);
  expect(f.putToStorage).toHaveBeenCalledTimes(1);
  expect(f.completeUpload).toHaveBeenCalledExactlyOnceWith('fixture-asset');
  expect(f.sendMessage).toHaveBeenCalledTimes(1);
  expect(f.render().button('common.sending')?.disabled).toBe(true);
  sent.reject(new Error('lost receipt'));
  await settle();
  expect(f.render().preview?.src).toBe('blob:synthetic-recording');
  expect(f.render().button('messages.voiceSend')?.disabled).toBe(true);
  expect(f.render().button('messages.voiceDiscard')?.disabled).toBe(true);
  expect(f.render().button('messages.checkSentMessage')?.disabled).toBe(false);
  expect(f.render().button('messages.retrySameMessage')).toBeUndefined();
  const review = f.render().button('messages.checkSentMessage')?.onClick;
  review?.();
  review?.();
  expect(f.checkSentMessage).toHaveBeenCalledExactlyOnceWith(...f.sendMessage.mock.calls[0]!);
  expect(f.render().button('messages.checkSentMessage')?.disabled).toBe(true);
  check.resolve({ ok: true });
  await settle();
  expect(f.render().preview).toBeUndefined();
  expect(f.render().button('messages.checkSentMessage')).toBeUndefined();
  capability.resolve(true);
  await settle();
  expect(f.render().button('messages.retrySameMessage')).toBeUndefined();
  expect(f.onSent).toHaveBeenCalledTimes(1);
  expect(f.track).not.toHaveBeenCalled();
  expect(f.retryKeyedMessage).not.toHaveBeenCalled();
  expect(f.discardMedia).not.toHaveBeenCalled();
  expect(f.sendMessage).toHaveBeenCalledTimes(1);
});

it('explicit same-key voice retry keeps original asset/key, rejects duplicate taps and retires conflict', async () => {
  const f = mount();
  f.sendMessage.mockResolvedValueOnce({ ok: false, code: 'MESSAGE_WRITE_UNCONFIRMED' });
  f.readKeyedMessageReplay.mockResolvedValueOnce(true);
  const retry = deferred<Result>();
  f.retryKeyedMessage.mockReturnValueOnce(retry.promise);
  await f.record();
  f.render().button('messages.voiceSend')?.onClick?.();
  await settle();
  expect(f.render().button('messages.retrySameMessage')?.disabled).toBe(false);
  const repeat = f.render().button('messages.retrySameMessage')?.onClick;
  repeat?.();
  repeat?.();
  expect(f.retryKeyedMessage).toHaveBeenCalledExactlyOnceWith(...f.sendMessage.mock.calls[0]!);
  expect(f.render().button('messages.checkSentMessage')?.disabled).toBe(true);
  retry.resolve({ ok: false, code: 'MESSAGE_REPLAY_CONFLICT' });
  await settle();
  expect(f.render().button('messages.retrySameMessage')).toBeUndefined();
  expect(f.render().button('messages.checkSentMessage')?.disabled).toBe(false);
  expect(f.render().preview?.src).toBe('blob:synthetic-recording');
  expect(f.requestUploadTicket).toHaveBeenCalledTimes(1);
  expect(f.putToStorage).toHaveBeenCalledTimes(1);
  expect(f.sendMessage).toHaveBeenCalledTimes(1);
  expect(f.discardMedia).not.toHaveBeenCalled();
  expect(f.onSent).not.toHaveBeenCalled();
});

it('retired voice draft owner ignores late capability and cannot check or replay an old asset', async () => {
  const f = mount();
  f.sendMessage.mockResolvedValueOnce({ ok: false, code: 'MESSAGE_WRITE_UNCONFIRMED' });
  const capability = deferred<boolean>();
  f.readKeyedMessageReplay.mockReturnValueOnce(capability.promise);
  await f.record();
  f.render().button('messages.voiceSend')?.onClick?.();
  await settle();
  const previousReview = f.render().button('messages.checkSentMessage')?.onClick;
  expect(previousReview).toBeDefined();
  f.dispose(); // the keyed conversation/owner component is retired
  capability.resolve(true);
  await settle();
  previousReview?.();
  expect(f.checkSentMessage).not.toHaveBeenCalled();
  expect(f.retryKeyedMessage).not.toHaveBeenCalled();
  expect(f.requestUploadTicket).toHaveBeenCalledTimes(1);
  expect(f.sendMessage).toHaveBeenCalledTimes(1);
  expect(f.onSent).not.toHaveBeenCalled();
});
