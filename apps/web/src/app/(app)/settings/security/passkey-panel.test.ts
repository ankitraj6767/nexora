import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import * as jsxRuntime from 'react/jsx-runtime';
import ts from 'typescript';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { emailUuid, singleEmailAttempt } from './email-receipts';

const owner = '0195cbb9-ec7a-7501-b234-2ed90fd4c210';
const binding = 'a'.repeat(64);
const credentialId = '0195cbb9-ec7a-7501-b234-2ed90fd4c211';
const href = 'https://fixture.test/settings/security';
const browser = { location: { href } };
const state = {
  slots: [] as unknown[],
  index: 0,
  completion: undefined as Promise<void> | undefined,
  begin: vi.fn(),
  finish: vi.fn(),
  remove: vi.fn(),
  create: vi.fn(),
  refresh: vi.fn(),
};

const { outputText } = ts.transpileModule(
  readFileSync(new URL('./PasskeysPanel.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'PasskeysPanel.tsx',
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  },
);
const deps: Record<string, unknown> = {
  react: {
    useState: (initial: unknown) => {
      const i = state.index++;
      if (!(i in state.slots)) state.slots[i] = initial;
      return [
        state.slots[i],
        (value: unknown) => {
          state.slots[i] = value;
        },
      ];
    },
    useRef: (initial: unknown) => {
      const i = state.index++;
      if (!(i in state.slots)) state.slots[i] = { current: initial };
      return state.slots[i];
    },
    useEffect: () => {},
    useTransition: () => [
      false,
      (action: () => Promise<void>) => {
        state.completion = action();
      },
    ],
  },
  'react/jsx-runtime': jsxRuntime,
  'next/navigation': { useRouter: () => ({ refresh: state.refresh }) },
  '@/lib/format': { absoluteTime: () => 'date', relativeTime: () => 'date' },
  '@/lib/webauthn-client': {
    webauthnSupported: () => true,
    createCredential: state.create,
    describeWebauthnError: () => 'cancelled',
  },
  '@/i18n/client': { useT: () => (key: string) => key },
  './passkey-actions': {
    beginPasskeyEnrolment: state.begin,
    finishPasskeyEnrolment: state.finish,
    removePasskey: state.remove,
  },
  './email-receipts': { emailUuid, singleEmailAttempt },
  './useStepUp': {
    useStepUp: () => ({ guard: (action: () => Promise<unknown>) => action(), prompt: null }),
  },
};
const compiled: Partial<typeof import('./PasskeysPanel')> = {};
const load = compileFunction(outputText, ['require', 'exports', 'window'], {
  filename: 'PasskeysPanel.tsx',
}) as (require: (key: string) => unknown, exports: typeof compiled, window: typeof browser) => void;
load(
  (key) => {
    if (!(key in deps)) throw Error('Unexpected dependency ' + key);
    return deps[key];
  },
  compiled,
  browser,
);
const Panel = compiled.PasskeysPanel!;
const old = {
  id: credentialId,
  label: 'Old key',
  backedUp: false,
  userVerificationCapable: true,
  createdAt: '2026-12-26T00:00:00Z',
};
type NodeProps = {
  children?: ReactNode;
  id?: string;
  onClick?: () => void;
  onChange?: (event: { target: { value: string } }) => void;
};
function elements(node: ReactNode): ReactElement<NodeProps>[] {
  if (!isValidElement<NodeProps>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(elements)];
}
function panel(passkeys: (typeof old)[] = []) {
  state.index = 0;
  return Panel({ userId: owner, binding, passkeys, factors: { code: false, passkey: true } });
}
function html(passkeys: (typeof old)[] = []) {
  return renderToStaticMarkup(panel(passkeys));
}
function click(key: string, passkeys: (typeof old)[] = []) {
  const button = elements(panel(passkeys)).find(
    (node) => node.type === 'button' && renderToStaticMarkup(node).includes(key),
  );
  expect(button?.props.onClick).toBeTypeOf('function');
  button?.props.onClick?.();
}
function fill(value: string) {
  const input = elements(panel()).find((node) => node.props.id === 'passkey-label');
  expect(input?.props.onChange).toBeTypeOf('function');
  input?.props.onChange?.({ target: { value } });
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((finish) => {
    resolve = finish;
  });
  return { promise, resolve };
}
beforeEach(() => {
  state.slots.length = 0;
  state.index = 0;
  state.completion = undefined;
  for (const fn of [state.begin, state.finish, state.remove, state.create, state.refresh])
    fn.mockReset();
  browser.location.href = href;
});
describe('passkey panel dispatch', () => {
  it('freezes the label and coalesces duplicate clicks while the browser ceremony runs', async () => {
    const ceremony = deferred<string>();
    state.begin.mockResolvedValue({ ok: true, options: { challenge: 'synthetic' } });
    state.create.mockReturnValue(ceremony.promise);
    state.finish.mockResolvedValue({ ok: true, credentialId });
    fill('Original label');
    click('security.passkeys.add');
    fill('Edited label');
    click('security.passkeys.add');
    ceremony.resolve('synthetic response');
    await state.completion;
    expect(state.begin).toHaveBeenCalledExactlyOnceWith(owner, binding);
    expect(state.finish).toHaveBeenCalledExactlyOnceWith(
      owner,
      binding,
      'synthetic',
      'synthetic response',
      'Original label',
    );
    expect(html()).toContain('security.passkeys.added');
  });
  it('does not finish an old browser ceremony after the view has moved', async () => {
    const ceremony = deferred<string>();
    state.begin.mockResolvedValue({ ok: true, options: { challenge: 'synthetic' } });
    state.create.mockReturnValue(ceremony.promise);
    click('security.passkeys.add');
    await Promise.resolve();
    await Promise.resolve();
    browser.location.href += '?moved=1';
    ceremony.resolve('synthetic response');
    await state.completion;
    expect(state.finish).not.toHaveBeenCalled();
    expect(html()).not.toContain('security.passkeys.added');
  });
  it('locks an unconfirmed enrollment rather than repeating it', async () => {
    state.begin.mockResolvedValue({ ok: true, options: { challenge: 'synthetic' } });
    state.create.mockResolvedValue('synthetic response');
    state.finish.mockResolvedValue({ ok: false, code: 'PASSKEY_SAVE_UNCONFIRMED' });
    click('security.passkeys.add');
    await state.completion;
    expect(html()).toContain('security.passkeys.saveUnconfirmed');
    expect(html()).not.toContain('security.passkeys.added');
    click('security.passkeys.add');
    expect(state.finish).toHaveBeenCalledTimes(1);
  });
  it('requires explicit removal confirmation and sends it only once', async () => {
    const operation = deferred<{ ok: true }>();
    state.remove.mockReturnValue(operation.promise);
    const snapshot = [old];
    click('security.passkeys.removeNamed', snapshot);
    expect(state.remove).not.toHaveBeenCalled();
    click('security.passkeys.confirmRemove', snapshot);
    click('security.passkeys.confirmRemove', snapshot);
    operation.resolve({ ok: true });
    await state.completion;
    expect(state.remove).toHaveBeenCalledExactlyOnceWith(owner, binding, credentialId);
    expect(html(snapshot)).toContain('security.passkeys.removed');
    expect(html(snapshot)).not.toContain('Old key');
    // A new server snapshot remains authoritative rather than reusing the old local overlay.
    expect(html([old])).toContain('Old key');
  });
});
