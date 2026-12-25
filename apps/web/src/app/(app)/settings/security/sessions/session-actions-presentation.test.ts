import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
const output = ts.transpileModule(
  readFileSync(new URL('./SessionActions.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'SessionActions.tsx',
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
type Components = typeof import('./SessionActions');
type Result = { ok: boolean; code?: string; sessionsEnded?: number };
type Props = { children?: ReactNode; onClick?: () => void };
function nodes(node: ReactNode): ReactElement<Props>[] {
  return isValidElement<Props>(node)
    ? [node, ...Children.toArray(node.props.children).flatMap(nodes)]
    : [];
}
function fixture() {
  const writes = vi.fn<(...args: string[]) => Promise<Result>>();
  const slots: unknown[] = [];
  let cursor = 0;
  let completion: Promise<void> | undefined;
  let cleanup: (() => void) | undefined;
  const reload = vi.fn();
  const deps: Record<string, unknown> = {
    react: {
      useState(initial: unknown) {
        const id = cursor++;
        if (!(id in slots)) slots[id] = initial;
        return [
          slots[id],
          (value: unknown) => {
            slots[id] = value;
          },
        ];
      },
      useRef(initial: unknown) {
        const id = cursor++;
        if (!(id in slots)) slots[id] = { current: initial };
        return slots[id];
      },
      useEffect(effect: () => () => void) {
        cleanup ??= effect();
      },
      useTransition: () => [
        false,
        (action: () => Promise<void>) => {
          completion = action();
        },
      ],
    },
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    '@/i18n/client': {
      useT: () => (key: string, values?: { count: number }) => key + (values?.count ?? ''),
    },
    '../security-actions': {
      revokeSession: writes,
      revokeOtherSessions: writes,
      signOutHere: vi.fn(),
    },
  };
  const exports = {} as Components;
  const load = compileFunction(output, ['exports', 'require', 'window']) as (
    exports: Components,
    require: (id: string) => unknown,
    window: unknown,
  ) => void;
  load(exports, (id) => deps[id], {
    location: { href: 'https://fixture.test/settings/security/sessions', reload },
  });
  function render(bulk: boolean, count = 2) {
    cursor = 0;
    return bulk
      ? exports.RevokeOthersButton({ userId: 'fixture-user', binding: 'fixture-binding', count })
      : exports.SessionRowActions({
          userId: 'fixture-user',
          binding: 'fixture-binding',
          current: false,
          sessionId: 'fixture-session',
        });
  }
  function click(bulk: boolean) {
    const node = nodes(render(bulk)).find((row) => row.type === 'button');
    if (!node?.props.onClick) throw Error('missing button');
    return node.props.onClick;
  }
  return {
    writes,
    click,
    html: (bulk: boolean, count?: number) => renderToStaticMarkup(render(bulk, count)),
    completion: () => completion,
    detach: () => cleanup?.(),
  };
}
function deferred() {
  let settle!: (result: Result) => void;
  const promise = new Promise<Result>((resolve) => {
    settle = resolve;
  });
  return { promise, settle };
}
it.each([true, false])(
  'does not duplicate or replay an unconfirmed session action (bulk=%s)',
  async (bulk) => {
    const f = fixture();
    const response = deferred();
    f.writes.mockReturnValue(response.promise);
    const click = f.click(bulk);
    click();
    click();
    expect(f.writes).toHaveBeenCalledOnce();
    response.settle({ ok: false, code: 'SESSION_REVOCATION_UNCONFIRMED' });
    await f.completion();
    click();
    expect(f.writes).toHaveBeenCalledOnce();
    expect(f.html(bulk)).toContain('security.sessions.revokeUnconfirmed');
  },
);
it('bulk exact count survives authoritative zero list but no fabricated success', async () => {
  const f = fixture();
  f.writes.mockResolvedValue({ ok: true, sessionsEnded: 3 });
  f.click(true)();
  await f.completion();
  expect(f.html(true, 0)).toContain('security.sessions.signedOutOthers3');
  expect(f.html(true, 0)).not.toContain('security.sessions.signOutOthers');
});
it('late response after detachment cannot show success', async () => {
  const f = fixture();
  const response = deferred();
  f.writes.mockReturnValue(response.promise);
  f.click(false)();
  f.detach();
  response.settle({ ok: true });
  await f.completion();
  expect(f.html(false)).not.toContain('security.sessions.signedOutDevice');
});
