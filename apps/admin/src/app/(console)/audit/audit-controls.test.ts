import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { beforeEach, expect, it, vi } from 'vitest';
import type { ChainVerification } from '@/lib/types';
type Props = { children?: ReactNode; className?: string; onClick?: () => void; disabled?: boolean };
const verify = vi.fn();
const shortId = vi.fn((v: string) => v.slice(0, 8));
const timestamp = vi.fn((v: string) => v);
type Component = typeof import('./VerifyChain').VerifyChain;
const source = ts.transpileModule(
  readFileSync(new URL('./VerifyChain.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'VerifyChain.tsx',
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
const load = compileFunction(source, ['exports', 'require']) as (
  exports: { VerifyChain: Component },
  dep: (name: string) => unknown,
) => void;
function elements(node: ReactNode): ReactElement<Props>[] {
  if (!isValidElement<Props>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(elements)];
}
function fixture() {
  let at = 0;
  const hooks: unknown[] = [];
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    '@/lib/format': { shortId, timestamp },
    './actions': { verifyChain: verify },
    react: {
      useRef: (v: unknown) => {
        const i = at++;
        if (!(i in hooks)) hooks[i] = { current: v };
        return hooks[i];
      },
      useState: (v: unknown) => {
        const i = at++;
        if (!(i in hooks)) hooks[i] = v;
        return [
          hooks[i],
          (next: unknown) => {
            hooks[i] = next;
          },
        ];
      },
    },
  };
  const exports = {} as { VerifyChain: Component };
  load(exports, (n) => {
    if (!(n in deps)) throw Error(n);
    return deps[n];
  });
  return {
    render: () => {
      at = 0;
      const nodes = elements(exports.VerifyChain());
      return {
        button: nodes.find((n) => n.type === 'button')?.props,
        strings: nodes
          .flatMap((n) =>
            Children.toArray(n.props.children).filter((v): v is string => typeof v === 'string'),
          )
          .join(' '),
      };
    },
  };
}
const baseline: ChainVerification = {
  intact: true,
  rowsChecked: 4,
  shardsChecked: 1,
  breaks: [],
  headProtected: false,
  archiveEnabled: false,
  archiveCrossChecked: false,
  seals: [],
};
beforeEach(() => vi.clearAllMocks());
it('explicit verification only and empty result is no integrity conclusion', async () => {
  const f = fixture();
  expect(verify).not.toHaveBeenCalled();
  verify.mockResolvedValue({ verification: { ...baseline, rowsChecked: 0, shardsChecked: 0 } });
  f.render().button?.onClick?.();
  await vi.waitFor(() => expect(f.render().strings).toContain('No audit rows were checked'));
  expect(f.render().strings).not.toContain('No tampering detected');
});
it('archive-only finding renders without invoking row identity/timestamp formatters', async () => {
  const f = fixture();
  verify.mockResolvedValue({
    verification: {
      ...baseline,
      intact: false,
      archiveEnabled: true,
      breaks: [{ shardKey: 0, sequenceNo: 3, detail: 'Synthetic seal mismatch' }],
    },
  });
  f.render().button?.onClick?.();
  await vi.waitFor(() => expect(f.render().strings).toContain('Seal finding'));
  expect(f.render().strings).toContain('Not an event');
  expect(shortId).not.toHaveBeenCalled();
  expect(timestamp).not.toHaveBeenCalled();
});
it('cross-checked seal still reports unsealed rows and not full tail protection', async () => {
  const f = fixture();
  verify.mockResolvedValue({
    verification: {
      ...baseline,
      headProtected: true,
      archiveEnabled: true,
      archiveCrossChecked: true,
      seals: [
        {
          shardKey: 0,
          status: 'OK',
          sealsChecked: 1,
          lastSealIndex: 1,
          lastSealedSeq: 3,
          dbTipSeq: 4,
          unsealedRows: 1,
          archiveChecked: true,
          detail: 'Synthetic seal',
        },
      ],
    },
  });
  f.render().button?.onClick?.();
  await vi.waitFor(() =>
    expect(f.render().strings).toContain('Rows after the latest seal are not protected'),
  );
  expect(f.render().strings).toContain('Unsealed rows');
  expect(f.render().strings).toContain('Compared');
});
it('a lost audited transport never shows a success message or repeats automatically', async () => {
  const f = fixture();
  let reject: (why: unknown) => void = () => undefined;
  verify.mockReturnValue(
    new Promise((_resolve, r) => {
      reject = r;
    }),
  );
  const click = f.render().button?.onClick;
  click?.();
  click?.();
  expect(verify).toHaveBeenCalledOnce();
  reject(new Error('transport'));
  await vi.waitFor(() =>
    expect(f.render().strings).toContain('No integrity conclusion can be made'),
  );
  expect(f.render().strings).not.toContain('No tampering detected');
  expect(verify).toHaveBeenCalledOnce();
});
