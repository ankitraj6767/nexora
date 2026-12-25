import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
type View = { type: unknown; props: Record<string, unknown> };
type Result = { ok: boolean; code?: string; error?: string };
function elements(tree: unknown): View[] {
  if (Array.isArray(tree)) return tree.flatMap(elements);
  if (!tree || typeof tree !== 'object' || !('props' in tree)) return [];
  const node = tree as View;
  return [node, ...elements(node.props.children)];
}
function deferred() {
  let settle!: (result: Result) => void;
  const promise = new Promise<Result>((resolve) => {
    settle = resolve;
  });
  return { promise, settle };
}
function fixture(
  mode: 'delete' | 'deactivate',
  gate: { acquire: () => boolean; release: () => void; busy: boolean },
) {
  const cells: unknown[] = [];
  let cursor = 0;
  let pending: Promise<void> | undefined;
  let cleanup: (() => void) | undefined;
  const writes = vi.fn<(...args: string[]) => Promise<Result>>();
  const router = { push: vi.fn() };
  const location = { href: 'https://fixture.test/settings/account' };
  const element = (type: unknown, props: Record<string, unknown>) => ({ type, props });
  const deps: Record<string, unknown> = {
    react: {
      createContext: () => ({}),
      useContext: () => gate,
      useState(initial: unknown) {
        const slot = cursor++;
        if (!(slot in cells)) cells[slot] = initial;
        return [
          cells[slot],
          (value: unknown) => {
            cells[slot] = value;
          },
        ];
      },
      useRef(initial: unknown) {
        return (cells[cursor++] ??= { current: initial });
      },
      useEffect(effect: () => () => void) {
        cleanup ??= effect();
      },
      useTransition: () => [
        false,
        (work: () => Promise<void>) => {
          pending = work();
        },
      ],
    },
    'react/jsx-runtime': { Fragment: 'fragment', jsx: element, jsxs: element },
    'next/navigation': { useRouter: () => router },
    '@/i18n/client': { useT: () => (key: string) => key },
    './account-actions': {
      deleteAccount: writes,
      deactivateAccount: writes,
      cancelDeletion: vi.fn(),
    },
  };
  const code = ts.transpileModule(
    readFileSync(new URL('./DangerZone.tsx', import.meta.url), 'utf8'),
    {
      fileName: 'DangerZone.tsx',
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
      },
    },
  ).outputText;
  const exported = {} as {
    DangerZone: (input: { mode: 'deactivate' | 'delete'; userId: string; binding: string }) => View;
  };
  const load = compileFunction(code, ['exports', 'require', 'window']) as (
    exports: typeof exported,
    require: (specifier: string) => unknown,
    window: unknown,
  ) => void;
  load(exported, (id) => deps[id], { location });
  const wrapper = exported.DangerZone({
    mode,
    userId: 'fixture-owner',
    binding: 'fixture-binding',
  });
  const component = wrapper.type as (props: Record<string, unknown>) => unknown;
  const read = () => {
    cursor = 0;
    return elements(component(wrapper.props));
  };
  const click = (node: View | undefined) => {
    if (typeof node?.props.onClick !== 'function') throw Error('missing button');
    (node.props.onClick as () => void)();
  };
  function prepare() {
    click(read().find((node) => node.type === 'button'));
    if (mode === 'delete') {
      const input = read().find((node) => node.props.id === 'danger-password');
      if (typeof input?.props.onChange === 'function')
        (input.props.onChange as (event: { target: { value: string } }) => void)({
          target: { value: 'fixture-password' },
        });
    }
    const button = read()
      .filter((node) => node.type === 'button')
      .at(-1);
    if (!button) throw Error('missing confirmation');
    return () => click(button);
  }
  return { writes, router, prepare, read, pending: () => pending, detach: () => cleanup?.() };
}
function gateFixture() {
  const gate = {
    busy: false,
    acquire() {
      if (gate.busy) return false;
      gate.busy = true;
      return true;
    },
    release() {
      gate.busy = false;
    },
  };
  return gate;
}
it('one deliberate destructive action; shared scope refuses competing pause and repeated submit', async () => {
  const gate = gateFixture();
  const deletion = fixture('delete', gate),
    pause = fixture('deactivate', gate);
  const del = deletion.prepare(),
    paused = pause.prepare();
  const response = deferred();
  deletion.writes.mockReturnValue(response.promise);
  del();
  del();
  paused();
  expect(deletion.writes).toHaveBeenCalledExactlyOnceWith(
    'fixture-owner',
    'fixture-binding',
    'fixture-password',
    '',
  );
  expect(pause.writes).not.toHaveBeenCalled();
  response.settle({ ok: false, code: 'LIFECYCLE_UNCONFIRMED' });
  await deletion.pending();
  del();
  paused();
  expect(deletion.writes).toHaveBeenCalledOnce();
  expect(pause.writes).not.toHaveBeenCalled();
  expect(deletion.read().find((node) => node.props.role === 'alert')).toBeDefined();
  expect(deletion.router.push).not.toHaveBeenCalled();
});
it('only exact confirmed native result navigates and retired view cannot navigate late', async () => {
  const active = fixture('deactivate', gateFixture());
  active.writes.mockResolvedValue({ ok: true });
  active.prepare()();
  await active.pending();
  expect(active.router.push).toHaveBeenCalledExactlyOnceWith('/login');
  const retired = fixture('delete', gateFixture());
  const response = deferred();
  retired.writes.mockReturnValue(response.promise);
  retired.prepare()();
  retired.detach();
  response.settle({ ok: true });
  await retired.pending();
  expect(retired.router.push).not.toHaveBeenCalled();
});
