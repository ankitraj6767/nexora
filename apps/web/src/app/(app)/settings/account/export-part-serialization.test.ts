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

function fixture(requestId: string): DataRequestView {
  return {
    requestId,
    type: 'EXPORT',
    status: 'COMPLETED',
    createdAt: '2026-06-01T00:00:00Z',
    cancellable: false,
    downloadable: true,
  };
}

type DownloadResult = { ok: true; url: string } | { ok: false; error: string };

it.each(['success', 'backend-refusal', 'action-rejection'] as const)(
  'keeps the initiating part stable while pending and handles %s',
  async (outcome) => {
    const cells: unknown[] = [];
    let cursor = 0;
    let processing: Promise<void> | undefined;
    let complete: (response: DownloadResult) => void = () => {};
    let rejectAction: (cause: Error) => void = () => {};
    const download = vi.fn(
      () =>
        new Promise<DownloadResult>((resolve, reject) => {
          complete = resolve;
          rejectAction = reject;
        }),
    );
    const navigation = { location: { href: '' } };
    const output = {} as { ExportPanel: (input: { requests: DataRequestView[] }) => unknown };
    const element = (type: string, props: Record<string, unknown>) => ({ type, props });
    const dependencies: Record<string, unknown> = {
      react: {
        useRef: (initial: unknown) => {
          const slot = cursor++;
          return (cells[slot] ??= { current: initial });
        },
        useState: (initial: unknown) => {
          const slot = cursor++;
          if (!(slot in cells)) cells[slot] = initial;
          return [
            cells[slot],
            (updated: unknown) => {
              cells[slot] = updated;
            },
          ];
        },
        useTransition: () => [
          !!processing,
          (work: () => Promise<void>) => {
            processing = work().finally(() => {
              processing = undefined;
            });
          },
        ],
      },
      'react/jsx-runtime': { Fragment: 'fragment', jsx: element, jsxs: element },
      '@/i18n/client': { useLocale: () => ({ t: (key: string) => key, formatLocale: 'en' }) },
      '@/lib/format': {
        absoluteTime: (value: string) => value,
        relativeTime: (value: string) => value,
      },
      './account-actions': { requestExport: vi.fn(), downloadExport: download },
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
    const loadPanel = compileFunction(source, ['exports', 'require', 'window']) as (
      exports: typeof output,
      require: (name: string) => unknown,
      window: typeof navigation,
    ) => void;
    loadPanel(output, (name) => dependencies[name], navigation);
    const requests = [fixture('archive-a'), fixture('archive-b')];
    function read() {
      cursor = 0;
      const tree = elements(output.ExportPanel({ requests }));
      const button = (text: string) =>
        tree.filter(
          (n) =>
            n.type === 'button' &&
            (n.props.children === text || elements(n.props.children)[0]?.props.children === text),
        );
      return {
        button,
        password: tree.find((n) => n.props.type === 'password'),
        alert: tree.find((n) => n.props.role === 'alert'),
      };
    }
    const click = (node: Element | undefined) => {
      const onClick = node?.props.onClick;
      if (typeof onClick !== 'function') throw new Error('Expected an actionable button');
      (onClick as () => void)();
    };

    click(read().button('settings.exportParts.get')[0]);
    let view = read();
    (view.password?.props.onChange as (event: { target: { value: string } }) => void)({
      target: { value: 'synthetic-password' },
    });
    view = read();
    const originalDownload = view.button('accountData.getData')[0];
    click(originalDownload);
    click(originalDownload); // a second callback from the same frame
    click(view.button('settings.exportParts.get')[1]); // attempted switch before the disabled rebuild
    click(view.button('common.cancel')[0]);
    expect(download.mock.calls).toEqual([['archive-a', 'synthetic-password', 1]]);
    expect(read().password?.props.id).toBe('export-password-archive-a');
    const archiveButtons = read().button('settings.exportParts.get');
    expect(archiveButtons).toHaveLength(2);
    expect(archiveButtons.every((n) => n.props.disabled === true)).toBe(true);
    expect(navigation.location.href).toBe('');

    const signedUrl = 'https://example.invalid/synthetic-part';
    if (outcome === 'success') {
      complete({ ok: true, url: signedUrl });
    } else if (outcome === 'backend-refusal') {
      complete({ ok: false, error: 'Incorrect password.' });
    } else {
      rejectAction(new Error('private transport error'));
    }
    await expect(processing).resolves.toBeUndefined();
    expect(download.mock.calls).toEqual([['archive-a', 'synthetic-password', 1]]);
    expect(navigation.location.href).toBe(outcome === 'success' ? signedUrl : '');
    if (outcome === 'success') {
      expect(read().password).toBeUndefined();
      expect(read().alert).toBeUndefined();
    } else {
      expect(read().password?.props.id).toBe('export-password-archive-a');
      expect(read().button('accountData.getData')[0]?.props.disabled).toBe(false);
      expect(read().alert?.props.children).toBe(
        outcome === 'backend-refusal' ? 'Incorrect password.' : 'accountData.downloadUnconfirmed',
      );
    }
    click(read().button('settings.exportParts.get')[1]);
    expect(read().password?.props.id).toBe('export-password-archive-b');
    expect(read().password?.props.value).toBe('');
  },
);
