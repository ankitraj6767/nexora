import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { Children, isValidElement, type ReactNode, type ReactElement } from 'react';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import * as receipt from '@/lib/message-document-receipt';
import * as videoReceipt from '@/lib/message-video-receipt';
import type { UploadTicket } from '@/lib/types';
type Component = typeof import('./DocumentAttachment').DocumentAttachment;
type Props = {
  children?: ReactNode;
  disabled?: boolean;
  onChange?: (event: { target: { files: File[]; value: string } }) => void;
  onClick?: () => void;
  type?: string;
  title?: string;
  value?: number;
  href?: string;
};
function nodes(node: ReactNode): ReactElement<Props>[] {
  return isValidElement<Props>(node)
    ? [node, ...Children.toArray(node.props.children).flatMap(nodes)]
    : [];
}
function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
}
async function settle() {
  for (let i = 0; i < 18; i++) await Promise.resolve();
}
const source = ts.transpileModule(
  readFileSync(new URL('./DocumentAttachment.tsx', import.meta.url), 'utf8'),
  {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
const viewer = '11111111-1111-4111-8111-111111111111',
  conversationId = '22222222-2222-4222-8222-222222222222',
  assetId = '33333333-3333-4333-8333-333333333333',
  ticketId = '44444444-4444-4444-8444-444444444444';
const scope = { viewerId: viewer, conversationId },
  config = { allowedTypes: ['text/plain'], maxBytes: 1024 };
const file = new File(['synthetic witness'], 'witness.txt', { type: 'text/plain' });
const ticket: UploadTicket = {
  assetId,
  ticketId,
  url: 'https://storage.example.invalid/put',
  method: 'PUT',
  headers: { 'Content-Type': 'text/plain', 'Content-Length': String(file.size) },
  expiresAt: new Date(Date.now() + 60000).toISOString(),
};
function mount(mode: 'document' | 'video' = 'document', enabled = true) {
  let index = 0,
    actor = viewer,
    available: receipt.DocumentConfig | undefined = config;
  const slots: unknown[] = [];
  const effects = new Map<number, string>();
  const begin = vi
      .fn<typeof import('./document-actions').beginDocumentUpload>()
      .mockResolvedValue({ ok: true, ticket }),
    complete = vi
      .fn<typeof import('./document-actions').completeDocumentUpload>()
      .mockResolvedValue({ ok: true, status: 'UPLOADED' }),
    read = vi
      .fn<typeof import('./document-actions').readDocumentStatus>()
      .mockResolvedValue({ ok: true, status: 'READY' }),
    send = vi
      .fn<typeof import('./document-actions').sendDocumentMessage>()
      .mockResolvedValue({ ok: false, unconfirmed: true }),
    check = vi
      .fn<typeof import('./document-actions').checkSentDocument>()
      .mockResolvedValue({ ok: true });
  const abort = vi.fn(),
    put = vi.fn(
      (
        _url: string,
        _method: string,
        _headers: Record<string, string>,
        _file: Blob,
        progress: (fraction: number) => void,
      ) => {
        progress(1);
        return { promise: Promise.resolve(), abort };
      },
    );
  const active = vi.fn<(value: boolean) => void>();
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    react: {
      useState(initial: unknown) {
        const i = index++;
        if (!(i in slots)) slots[i] = initial;
        return [
          slots[i],
          (value: unknown) => {
            slots[i] =
              typeof value === 'function' ? (value as (old: unknown) => unknown)(slots[i]) : value;
          },
        ];
      },
      useRef(initial: unknown) {
        const i = index++;
        if (!(i in slots)) slots[i] = { current: initial };
        return slots[i];
      },
      useEffect(action: () => unknown, dependencies: unknown[]) {
        const i = index++;
        const key = JSON.stringify(dependencies);
        if (effects.get(i) !== key) {
          effects.set(i, key);
          action();
        }
      },
    },
    '@/i18n/client': { useT: () => (key: string) => key },
    '@/app/_post/reactions': { useReactionViewer: () => actor },
    '@/lib/upload-client': { putToStorage: put },
    '@/lib/message-document-receipt': receipt,
    '@/lib/message-video-receipt': videoReceipt,
    './video-actions':
      mode === 'video'
        ? {
            beginVideoUpload: begin,
            completeVideoUpload: complete,
            readVideoStatus: read,
            sendVideoMessage: send,
            checkSentVideo: check,
          }
        : {},
    './document-actions':
      mode === 'document'
        ? {
            beginDocumentUpload: begin,
            completeDocumentUpload: complete,
            readDocumentStatus: read,
            sendDocumentMessage: send,
            checkSentDocument: check,
          }
        : {},
  };
  const exports = {} as { DocumentAttachment: Component };
  const load = compileFunction(source, ['exports', 'require']) as (
    value: typeof exports,
    require: (key: string) => unknown,
  ) => void;
  load(exports, (key) => {
    if (!(key in deps)) throw Error('Unexpected document dependency ' + key);
    return deps[key];
  });
  function render() {
    index = 0;
    const tree = nodes(
      exports.DocumentAttachment({
        scope,
        config: available,
        mode,
        videoEnabled: enabled,
        disabled: false,
        onActiveChange: active,
      }),
    );
    const button = (label: string) =>
      tree.find((node) => node.type === 'button' && node.props.children === label)?.props;
    return {
      tree,
      button,
      select: (next: File) =>
        tree
          .find((node) => node.type === 'input' && node.props.type === 'file')
          ?.props.onChange?.({ target: { files: [next], value: 'fixture' } }),
      selected: tree.some((node) => node.props.title === file.name),
    };
  }
  render();
  return {
    render,
    begin,
    complete,
    read,
    send,
    check,
    put,
    active,
    abort,
    retire() {
      actor = ticketId;
    },
    unavailable() {
      available = undefined;
    },
  };
}
it('document upload exact once, explicit ready check, unknown send freezes same file/key and read-only review, no replay', async () => {
  const f = mount();
  f.render().select(file);
  expect(f.active).toHaveBeenLastCalledWith(true);
  expect(f.render().selected).toBe(true);
  const upload = f.render().button('messages.documentPrepare')?.onClick;
  upload?.();
  upload?.();
  await settle();
  expect(f.begin).toHaveBeenCalledTimes(1);
  expect(f.put).toHaveBeenCalledTimes(1);
  expect(f.complete).toHaveBeenCalledTimes(1);
  expect(f.send).not.toHaveBeenCalled();
  f.render().button('messages.documentCheckStatus')?.onClick?.();
  await settle();
  expect(f.read).toHaveBeenCalledTimes(1);
  const send = f.render().button('messages.documentSend')?.onClick;
  send?.();
  send?.();
  await settle();
  expect(f.send).toHaveBeenCalledTimes(1);
  expect(f.render().selected).toBe(true);
  expect(f.render().button('messages.documentRemoveSelection')).toBeUndefined();
  expect(f.render().button('messages.documentSend')).toBeUndefined();
  const attempt = f.send.mock.calls[0]?.[1];
  expect(attempt).toMatchObject({
    assetId,
    contentType: file.type,
    byteSize: file.size,
  });
  expect(attempt?.clientId).toMatch(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i);
  f.unavailable();
  expect(f.render().selected).toBe(true);
  f.render().button('messages.documentCheckSent')?.onClick?.();
  await settle();
  expect(f.check).toHaveBeenCalledExactlyOnceWith(scope, attempt);
  expect(f.active).toHaveBeenLastCalledWith(false);
  expect(f.render().selected).toBe(false);
  expect(f.send).toHaveBeenCalledTimes(1);
  expect(f.put).toHaveBeenCalledTimes(1);
});
it('ambiguous completion can only check current selected asset and explicitly finish same confirmed PUT, no new ticket', async () => {
  const f = mount();
  f.complete
    .mockResolvedValueOnce({ ok: false, unconfirmed: true })
    .mockResolvedValueOnce({ ok: true, status: 'READY' });
  f.read.mockResolvedValueOnce({ ok: true, status: 'PENDING' });
  f.render().select(file);
  f.render().button('messages.documentPrepare')?.onClick?.();
  await settle();
  expect(f.render().button('messages.documentFinishUpload')).toBeDefined();
  f.render().button('messages.documentCheckStatus')?.onClick?.();
  await settle();
  f.render().button('messages.documentFinishUpload')?.onClick?.();
  await settle();
  expect(f.complete).toHaveBeenCalledTimes(2);
  expect(f.complete.mock.calls[1]).toEqual(f.complete.mock.calls[0]);
  expect(f.begin).toHaveBeenCalledTimes(1);
  expect(f.put).toHaveBeenCalledTimes(1);
  expect(f.render().button('messages.documentSend')).toBeDefined();
  expect(f.send).not.toHaveBeenCalled();
});
it('invalid type and retired current actor never upload or send stale selection', async () => {
  const f = mount();
  f.render().select(new File(['x'], 'wrong.png', { type: 'image/png' }));
  expect(f.active).not.toHaveBeenCalled();
  expect(f.begin).not.toHaveBeenCalled();
  f.render().select(file);
  const held = deferred<{ ok: true; ticket: UploadTicket }>();
  f.begin.mockReturnValueOnce(held.promise);
  f.render().button('messages.documentPrepare')?.onClick?.();
  f.retire();
  expect(f.render().tree).toHaveLength(0);
  held.resolve({ ok: true, ticket });
  await settle();
  expect(f.put).not.toHaveBeenCalled();
  expect(f.complete).not.toHaveBeenCalled();
  expect(f.send).not.toHaveBeenCalled();
});

it('video controls require exact true capability and keep immutable standalone media attempt', async () => {
  const off = mount('video', false);
  expect(off.render().tree).toHaveLength(0);
  const f = mount('video', true),
    clip = new File(['synthetic-video-fixture'], 'clip.mp4', { type: 'video/mp4' });
  f.render().select(clip);
  expect(f.active).toHaveBeenLastCalledWith(true);
  f.render().button('messages.videoPrepare')?.onClick?.();
  await settle();
  expect(f.begin).toHaveBeenCalledExactlyOnceWith(scope, {
    contentType: 'video/mp4',
    byteSize: clip.size,
  });
  f.render().button('messages.videoCheckStatus')?.onClick?.();
  await settle();
  const send = f.render().button('messages.videoSend')?.onClick;
  send?.();
  send?.();
  await settle();
  expect(f.send).toHaveBeenCalledTimes(1);
  expect(f.render().button('messages.videoSend')).toBeUndefined();
  expect(f.render().button('messages.videoRemoveSelection')).toBeUndefined();
  const attempt = f.send.mock.calls[0]?.[1];
  expect(attempt).toMatchObject({ assetId, contentType: 'video/mp4', byteSize: clip.size });
  f.render().button('messages.videoCheckSent')?.onClick?.();
  await settle();
  expect(f.check).toHaveBeenCalledExactlyOnceWith(scope, attempt);
  expect(f.put).toHaveBeenCalledTimes(1);
  expect(f.send).toHaveBeenCalledTimes(1);
  expect(f.active).toHaveBeenLastCalledWith(false);
});
