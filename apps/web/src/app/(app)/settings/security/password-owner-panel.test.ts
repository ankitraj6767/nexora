import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ api: vi.fn(), token: vi.fn(), revalidate: vi.fn() }));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: mocks.api,
}));
vi.mock('@/lib/session', () => ({ getAccessToken: mocks.token }));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidate }));
import { changePassword } from './security-actions';
import { passkeyBinding } from './passkey-session';
const user = '0195cbb9-ec7a-7501-b234-2ed90fd4c210';
const other = '0195cbb9-ec7a-7501-b234-2ed90fd4c211';
const sid = '0195cbb9-ec7a-7501-b234-2ed90fd4c212';
const token = (subject = user, session = sid) =>
  'fixture.' +
  Buffer.from(JSON.stringify({ sub: subject, sid: session })).toString('base64url') +
  '.fixture';
const binding = passkeyBinding(token(), user)!;
const oldPassword = 'fixture-old-password';
const newPassword = 'fixture-new-password';

beforeEach(() => {
  vi.resetAllMocks();
  mocks.token.mockResolvedValue(token());
});
it('withholds write after session replacement', async () => {
  mocks.token.mockResolvedValue(token(user, other));
  expect(await changePassword(user, binding, oldPassword, newPassword)).toMatchObject({
    ok: false,
  });
  expect(mocks.api).not.toHaveBeenCalled();
});
it('withholds write on mismatched own-read', async () => {
  mocks.api.mockResolvedValue({ isSelf: true, userId: other });
  expect(await changePassword(user, binding, oldPassword, newPassword)).toMatchObject({
    ok: false,
  });
  expect(mocks.api).toHaveBeenCalledOnce();
});
it('writes only once after independent own-read, no MFA query', async () => {
  mocks.api
    .mockResolvedValueOnce({ isSelf: true, userId: user })
    .mockImplementationOnce((_path: string, options: { onHeaders: (headers: Headers) => void }) => {
      options.onHeaders(new Headers({ 'content-type': 'application/json' }));
      return Promise.resolve({ otherSessionsEnded: 2 });
    });
  expect(await changePassword(user, binding, oldPassword, newPassword)).toEqual({
    ok: true,
    otherSessionsEnded: 2,
  });
  expect(mocks.api).toHaveBeenNthCalledWith(
    1,
    '/api/v1/users/me',
    expect.objectContaining({ noRetry: true }),
  );
  expect(mocks.api).toHaveBeenNthCalledWith(
    2,
    '/api/v1/auth/password/change',
    expect.objectContaining({
      noRetry: true,
      expectedStatus: 200,
      rejectRedirect: true,
    }),
  );
  expect(mocks.api).toHaveBeenCalledTimes(2);
});

const output = ts.transpileModule(
  readFileSync(new URL('./PasswordPanel.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'PasswordPanel.tsx',
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
type Component = typeof import('./PasswordPanel').PasswordPanel;
type Result = { ok: boolean; code?: string; otherSessionsEnded?: number; error?: string };
type Props = {
  children?: ReactNode;
  id?: string;
  onClick?: () => void;
  onSubmit?: (event: { preventDefault: () => void }) => void;
  onChange?: (event: { target: { value: string } }) => void;
};
function nodes(node: ReactNode): ReactElement<Props>[] {
  if (!isValidElement<Props>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(nodes)];
}
function fixture() {
  const writes = vi.fn<(...args: string[]) => Promise<Result>>();
  const slots: unknown[] = [];
  const effects = new Map<number, () => void>();
  let cursor = 0;
  let completion: Promise<void> | undefined;
  const location = { href: 'https://fixture.test/settings/security', reload: vi.fn() };
  const deps: Record<string, unknown> = {
    react: {
      useState: (initial: unknown) => {
        const id = cursor++;
        if (!(id in slots)) slots[id] = initial;
        return [slots[id], (value: unknown) => (slots[id] = value)];
      },
      useRef: (initial: unknown) => {
        const id = cursor++;
        if (!(id in slots)) slots[id] = { current: initial };
        return slots[id];
      },
      useEffect: (effect: () => () => void) => {
        const id = cursor++;
        if (!effects.has(id)) effects.set(id, effect());
      },
      useTransition: () => [
        false,
        (run: () => Promise<void>) => {
          completion = run();
        },
      ],
    },
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    '@/i18n/client': {
      useT: () => (key: string, values?: { count: number }) => key + (values?.count ?? ''),
    },
    './security-actions': { changePassword: writes },
  };
  const exports = {} as { PasswordPanel: Component };
  const load = compileFunction(output, ['exports', 'require', 'window']) as (
    exports: { PasswordPanel: Component },
    find: (name: string) => unknown,
    browser: { location: typeof location },
  ) => void;
  load(exports, (name) => deps[name], { location });
  function render() {
    cursor = 0;
    return exports.PasswordPanel({ userId: user, binding });
  }
  function submit() {
    const open = nodes(render()).find((node) => node.type === 'button');
    open?.props.onClick?.();
    for (const [id, value] of [
      ['current-password', oldPassword],
      ['new-password', newPassword],
      ['confirm-password', newPassword],
    ] as const) {
      nodes(render())
        .find((node) => node.props.id === id)
        ?.props.onChange?.({ target: { value } });
    }
    const handler = nodes(render()).find((node) => node.type === 'form')?.props.onSubmit;
    if (!handler) throw Error('missing fixture form');
    return () => handler({ preventDefault: () => {} });
  }
  return {
    writes,
    submit,
    completion: () => completion,
    html: () => renderToStaticMarkup(render()),
    detach: () => {
      for (const cleanup of effects.values()) cleanup();
      effects.clear();
    },
  };
}
function deferred() {
  let settle!: (result: Result) => void;
  const promise = new Promise<Result>((resolve) => {
    settle = resolve;
  });
  return { promise, settle };
}
it('duplicate submission sends one frozen action and exact returned count', async () => {
  const test = fixture();
  const response = deferred();
  test.writes.mockReturnValue(response.promise);
  const submit = test.submit();
  submit();
  submit();
  expect(test.writes).toHaveBeenCalledExactlyOnceWith(user, binding, oldPassword, newPassword);
  response.settle({ ok: true, otherSessionsEnded: 3 });
  await test.completion();
  expect(test.html()).toContain('security.password.changedEnded3');
});
it('ambiguous response retires the form, clears passwords, and old submit cannot replay', async () => {
  const test = fixture();
  test.writes.mockResolvedValue({ ok: false, code: 'PASSWORD_CHANGE_UNCONFIRMED' });
  const submit = test.submit();
  submit();
  await test.completion();
  submit();
  expect(test.writes).toHaveBeenCalledOnce();
  expect(test.html()).toContain('security.password.unconfirmed');
  expect(test.html()).not.toContain(newPassword);
});
it('detached panel does not show a late confirmed result', async () => {
  const test = fixture();
  const response = deferred();
  test.writes.mockReturnValue(response.promise);
  test.submit()();
  test.detach();
  response.settle({ ok: true, otherSessionsEnded: 4 });
  await test.completion();
  expect(test.html()).not.toContain('security.password.changedEnded4');
});
