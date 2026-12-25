import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import type { DataRequestView } from '@/lib/types';
type Element = { type: string; props: Record<string, unknown> };
function elements(tree: unknown): Element[] {
  if (Array.isArray(tree)) return tree.flatMap(elements);
  if (!tree || typeof tree !== 'object' || !('props' in tree)) return [];
  const node = tree as Element;
  return [node, ...elements(node.props.children)];
}
it.each([true, false])(
  'one export request, no stale owner notice or repeated write (fresh %s)',
  async (fresh) => {
    const cells: unknown[] = [];
    let cursor = 0;
    let pending: Promise<void> | undefined;
    let settle!: (value: { ok: boolean; alreadyQueued: boolean }) => void;
    const request = vi.fn(
      () =>
        new Promise<{ ok: boolean; alreadyQueued: boolean }>((resolve) => {
          settle = resolve;
        }),
    );
    const element = (type: string, props: Record<string, unknown>) => ({ type, props });
    const dependencies: Record<string, unknown> = {
      react: {
        useRef: (initial: unknown) => (cells[cursor++] ??= { current: initial }),
        useState(initial: unknown) {
          const index = cursor++;
          if (!(index in cells)) cells[index] = initial;
          return [
            cells[index],
            (value: unknown) => {
              cells[index] = value;
            },
          ];
        },
        useEffect: () => {},
        useTransition: () => [
          false,
          (work: () => Promise<void>) => {
            pending = work();
          },
        ],
      },
      'react/jsx-runtime': { Fragment: 'fragment', jsx: element, jsxs: element },
      '@/i18n/client': { useLocale: () => ({ t: (key: string) => key, formatLocale: 'en' }) },
      '@/lib/format': {
        absoluteTime: (value: string) => value,
        relativeTime: (value: string) => value,
      },
      './account-actions': { requestExport: request, downloadExport: vi.fn() },
      '../security/step-up-actions': {
        verifyCurrentStepUpScope: () => Promise.resolve({ ok: fresh }),
      },
    };
    const source = ts.transpileModule(
      readFileSync(new URL('./ExportPanel.tsx', import.meta.url), 'utf8'),
      {
        fileName: 'ExportPanel.tsx',
        compilerOptions: {
          module: ts.ModuleKind.CommonJS,
          target: ts.ScriptTarget.ES2022,
          jsx: ts.JsxEmit.ReactJSX,
        },
      },
    ).outputText;
    const exported = {} as {
      ExportPanel: (props: {
        scope: { userId: string; binding: string };
        requests: DataRequestView[];
      }) => unknown;
    };
    const load = compileFunction(source, ['exports', 'require', 'window']) as (
      exports: typeof exported,
      require: (id: string) => unknown,
      window: unknown,
    ) => void;
    load(exported, (id) => dependencies[id], {
      location: { href: 'https://fixture.test/settings/account' },
    });
    const render = () => {
      cursor = 0;
      return elements(
        exported.ExportPanel({
          scope: { userId: 'fixture-owner', binding: 'fixture-binding' },
          requests: [],
        }),
      );
    };
    const button = render().find((node) => node.type === 'button');
    const click = button?.props.onClick;
    if (typeof click !== 'function') throw Error('Missing request button');
    (click as () => void)();
    (click as () => void)();
    expect(request).toHaveBeenCalledExactlyOnceWith('fixture-owner', 'fixture-binding');
    settle({ ok: true, alreadyQueued: false });
    await pending;
    (click as () => void)();
    expect(request).toHaveBeenCalledOnce();
    const view = render();
    expect(view.some((node) => node.props.children === 'accountData.exportStarted')).toBe(fresh);
    expect(view.some((node) => node.props.children === 'accountData.exportUnconfirmed')).toBe(
      !fresh,
    );
  },
);
