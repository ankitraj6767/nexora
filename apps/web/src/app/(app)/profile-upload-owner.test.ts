import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import type { useAttachments } from './useAttachments';
type Hook = typeof useAttachments;
const output = ts.transpileModule(
  readFileSync(new URL('./useAttachments.ts', import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } },
).outputText;
const scope = { userId: 'fixture-owner', binding: 'fixture-binding' };
const ticket = {
  assetId: 'fixture-asset',
  url: 'https://fixture-storage.example.test/upload',
  method: 'PUT',
  headers: {},
};
function mount(scoped: boolean) {
  const slots: unknown[] = [];
  let hook = 0;
  const requestUploadTicket = vi.fn(() => Promise.resolve({ ok: true, ticket }));
  const completeUpload = vi.fn(() => Promise.resolve({ ok: true }));
  const discardMedia = vi.fn(() => Promise.resolve({ ok: true }));
  const putToStorage = vi.fn(() => ({ promise: Promise.resolve(), abort: vi.fn() }));
  const verifyCurrentStepUpScope = vi
    .fn<() => Promise<{ ok: boolean }>>()
    .mockResolvedValue({ ok: false });
  const dependencies: Record<string, unknown> = {
    react: {
      useState: (initial: unknown) => {
        const at = hook++;
        if (!(at in slots)) slots[at] = initial;
        return [
          slots[at],
          (next: unknown) => {
            slots[at] =
              typeof next === 'function' ? (next as (old: unknown) => unknown)(slots[at]) : next;
          },
        ];
      },
      useRef: (initial: unknown) => {
        const at = hook++;
        if (!(at in slots)) slots[at] = { current: initial };
        return slots[at];
      },
      useCallback: (value: unknown) => value,
      useEffect: () => undefined,
    },
    '@/lib/upload-client': {
      isVideoFile: () => false,
      precheck: () => null,
      putToStorage,
      UploadAborted: class extends Error {},
    },
    '@/i18n/client': { useT: () => (key: string) => key },
    './media-actions': { requestUploadTicket, completeUpload, discardMedia, importGif: vi.fn() },
    './settings/security/step-up-actions': { verifyCurrentStepUpScope },
  };
  const exports = {} as { useAttachments: Hook };
  const load = compileFunction(output, ['exports', 'require', 'URL']) as (
    exports: { useAttachments: Hook },
    require: (key: string) => unknown,
    URL: unknown,
  ) => void;
  load(
    exports,
    (key) => {
      if (!(key in dependencies)) throw Error('Unexpected dependency ' + key);
      return dependencies[key];
    },
    { createObjectURL: () => 'blob:fixture', revokeObjectURL: vi.fn() },
  );
  const render = () => {
    hook = 0;
    return exports.useAttachments(1, scoped ? { ownerScope: scope } : {});
  };
  return {
    render,
    requestUploadTicket,
    completeUpload,
    discardMedia,
    putToStorage,
    verifyCurrentStepUpScope,
  };
}
const file = new File([new Uint8Array([1])], 'fixture.png', { type: 'image/png' });
it('retires a scoped ticket before any storage transfer when the owner changes after dispatch', async () => {
  const f = mount(true);
  expect(f.render().add([file])).toEqual([]);
  await vi.waitFor(() => expect(f.render().items[0]?.state).toBe('failed'));
  const item = f.render().items[0]!;
  expect(item.retryBlocked).toBe(true);
  expect(f.requestUploadTicket).toHaveBeenCalledExactlyOnceWith(file.type, file.size, scope);
  expect(f.verifyCurrentStepUpScope).toHaveBeenCalledExactlyOnceWith(scope.userId, scope.binding);
  expect(f.putToStorage).not.toHaveBeenCalled();
  expect(f.completeUpload).not.toHaveBeenCalled();
  f.render().retry(item.localId);
  expect(f.requestUploadTicket).toHaveBeenCalledOnce();
});
it('keeps the unscoped composer’s original ticket, storage and completion calls', async () => {
  const f = mount(false);
  expect(f.render().add([file])).toEqual([]);
  await vi.waitFor(() => expect(f.render().items[0]?.state).toBe('done'));
  expect(f.requestUploadTicket).toHaveBeenCalledExactlyOnceWith(file.type, file.size);
  expect(f.putToStorage).toHaveBeenCalledOnce();
  expect(f.completeUpload).toHaveBeenCalledExactlyOnceWith(ticket.assetId);
  expect(f.verifyCurrentStepUpScope).not.toHaveBeenCalled();
});
