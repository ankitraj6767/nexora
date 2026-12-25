import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';

type View = { type: unknown; props: Record<string, unknown> };
type Result = { ok: true } | { ok: false; error: string } | { ok: false; unconfirmed: true };

function elements(tree: unknown): View[] {
  if (Array.isArray(tree)) return tree.flatMap(elements);
  if (!tree || typeof tree !== 'object' || !('props' in tree)) return [];
  const node = tree as View;
  return [node, ...elements(node.props.children)];
}

it.each(['native-unconfirmed', 'flight-rejected', 'definite-refusal', 'confirmed'] as const)(
  'handles a cancellation result without automatic resend: %s',
  async (outcome) => {
    const cells: unknown[] = [];
    let cursor = 0;
    let pending: Promise<void> | undefined;
    let complete: (result: Result) => void = () => {};
    let reject: (error: Error) => void = () => {};
    const cancellation = vi.fn(
      () =>
        new Promise<Result>((resolve, failure) => {
          complete = resolve;
          reject = failure;
        }),
    );
    const router = { push: vi.fn(), replace: vi.fn(), refresh: vi.fn() };
    const element = (type: unknown, props: Record<string, unknown>) => ({ type, props });
    const dependencies: Record<string, unknown> = {
      react: {
        createContext: () => ({}),
        useContext: () => ({ acquire: () => true, release: () => {} }),
        useEffect: () => {},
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
        useTransition: () => [
          pending !== undefined,
          (work: () => Promise<void>) => {
            pending = work().finally(() => {
              pending = undefined;
            });
          },
        ],
      },
      'react/jsx-runtime': { Fragment: 'fragment', jsx: element, jsxs: element },
      'next/navigation': { useRouter: () => router },
      '@/i18n/client': { useT: () => (key: string) => key },
      './account-actions': {
        cancelDeletion: cancellation,
        deactivateAccount: vi.fn(),
        deleteAccount: vi.fn(),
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
      DangerZone: (input: {
        mode: 'cancel-deletion';
        userId: string;
        binding: string;
        marker: string;
      }) => View;
    };
    const load = compileFunction(code, ['exports', 'require', 'window']) as (
      exports: typeof exported,
      require: (specifier: string) => unknown,
      window: unknown,
    ) => void;
    load(
      exported,
      (specifier) => {
        if (!Object.hasOwn(dependencies, specifier)) {
          throw new Error('Unexpected dependency: ' + specifier);
        }
        return dependencies[specifier];
      },
      { location: { href: 'https://fixture.test/settings/account' } },
    );
    const wrapper = exported.DangerZone({
      mode: 'cancel-deletion',
      userId: 'fixture-owner',
      binding: 'fixture-binding',
      marker: 'fixture-marker',
    });
    const component = wrapper.type as (props: Record<string, unknown>) => unknown;
    function read() {
      cursor = 0;
      const nodes = elements(component(wrapper.props));
      return {
        button: nodes.find((n) => n.type === 'button'),
        link: nodes.find((n) => n.type === 'a'),
        alert: nodes.find((n) => n.props.role === 'alert'),
      };
    }
    const click = (view: View | undefined) => {
      if (typeof view?.props.onClick !== 'function')
        throw new Error('Missing cancellation control');
      (view.props.onClick as () => void)();
    };
    const first = read();
    expect(first.link).toBeUndefined();
    click(first.button);
    click(first.button);
    expect(cancellation).toHaveBeenCalledOnce();
    expect(read().button?.props.disabled).toBe(true);
    expect(read().link).toBeUndefined();

    if (outcome === 'flight-rejected') reject(new Error('Do not render transport detail'));
    else if (outcome === 'native-unconfirmed') complete({ ok: false, unconfirmed: true });
    else if (outcome === 'definite-refusal') complete({ ok: false, error: 'Fixture refusal' });
    else complete({ ok: true });

    await expect(pending).resolves.toBeUndefined();
    expect(cancellation).toHaveBeenCalledOnce();
    expect(router.push).not.toHaveBeenCalled();
    expect(router.replace).not.toHaveBeenCalled();
    expect(router.refresh).not.toHaveBeenCalled();

    const current = read();
    if (outcome === 'definite-refusal') {
      expect(current.alert?.props.children).toBe('Fixture refusal');
      expect(current.button?.props.disabled).toBe(true);
      expect(current.link?.props.href).toBe('/settings/account?deletionStatus=check');
      click(first.button);
      expect(cancellation).toHaveBeenCalledOnce();
    } else {
      expect(current.button?.props.disabled).toBe(true);
      expect(current.link?.props.href).toBe('/settings/account?deletionStatus=check');
      expect(current.link?.props.onClick).toBeUndefined();
      expect(current.alert?.props.children).toBe(
        outcome === 'confirmed' ? undefined : 'accountData.cancelDeletionUnconfirmed',
      );
      click(first.button); // even a retained callback cannot send another write
      expect(cancellation).toHaveBeenCalledOnce();
    }
  },
);
