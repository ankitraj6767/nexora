import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { beforeEach, expect, it, vi } from 'vitest';

type Props = { children?: ReactNode; disabled?: boolean; href?: string; onClick?: () => void };
const caseId = '00000000-0000-4000-8000-000000000001';
const lockToken = '00000000-0000-4000-8000-000000000002';
const claimNext = vi.fn(),
  releaseCase = vi.fn(),
  assign = vi.fn(),
  reload = vi.fn();
function elements(node: ReactNode): ReactElement<Props>[] {
  if (!isValidElement<Props>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(elements)];
}

function fixture(claim: boolean) {
  const hooks: unknown[] = [];
  let cursor = 0;
  const pending: Promise<void>[] = [];
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { jsx, jsxs },
    './actions': { claimNext },
    '../../queues/actions': { releaseCase },
    react: {
      useTransition: () => [
        false,
        (callback: () => Promise<void>) => {
          pending.push(callback());
        },
      ],
      useRef: (value: unknown) => {
        const i = cursor++;
        if (!(i in hooks)) hooks[i] = { current: value };
        return hooks[i];
      },
      useState: (value: unknown) => {
        const i = cursor++;
        if (!(i in hooks)) hooks[i] = value;
        return [
          hooks[i],
          (next: unknown) => {
            hooks[i] = next;
          },
        ];
      },
    },
  };
  const location = { assign, reload };
  const file = claim ? './ClaimButton.tsx' : '../cases/[caseId]/ReleaseButton.tsx';
  const source = ts.transpileModule(readFileSync(new URL(file, import.meta.url), 'utf8'), {
    fileName: file,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
  type Component = (props: { queueName: string; depth: number; caseId: string }) => ReactNode;
  const exports = {} as Record<string, Component>;
  const load = compileFunction(source, ['exports', 'require', 'window']) as (
    exports: Record<string, Component>,
    dependency: (name: string) => unknown,
    window: { location: typeof location },
  ) => void;
  load(
    exports,
    (name) => {
      if (!(name in deps)) throw Error(name);
      return deps[name];
    },
    { location },
  );
  return {
    render: () => {
      cursor = 0;
      const component = exports[claim ? 'ClaimButton' : 'ReleaseButton'];
      if (!component) throw Error('Missing actual component');
      const nodes = elements(component({ caseId, queueName: 'GENERAL', depth: 1 }));
      return {
        button: nodes.find((n) => n.type === 'button')?.props,
        link: nodes.find((n) => n.type === 'a')?.props,
        reload: nodes.find((n) => n.type === 'button' && n.props.children === 'Reload case')?.props,
        messages: nodes.filter((n) => n.type === 'p').map((n) => n.props.children),
      };
    },
    settle: async () => {
      await Promise.all(pending);
    },
  };
}
beforeEach(() => vi.resetAllMocks());
it('claim transport loss holds synchronous duplicate gate, no false empty and read-only reconciliation', async () => {
  const f = fixture(true);
  claimNext.mockRejectedValue(new Error('transport'));
  const click = f.render().button?.onClick;
  click?.();
  click?.();
  await f.settle();
  expect(claimNext).toHaveBeenCalledOnce();
  expect(assign).not.toHaveBeenCalled();
  expect(f.render().button?.disabled).toBe(true);
  expect(f.render().messages).toEqual(
    expect.arrayContaining([expect.stringContaining('could not confirm')]),
  );
  expect(f.render().link?.href).toBe('/queues');
});
it('exact claim native navigation happens once, with scoped lock token', async () => {
  const f = fixture(true);
  claimNext.mockResolvedValue({ claimed: { caseId, lockToken } });
  const click = f.render().button?.onClick;
  click?.();
  click?.();
  await f.settle();
  expect(claimNext).toHaveBeenCalledOnce();
  expect(assign).toHaveBeenCalledExactlyOnceWith(`/cases/${caseId}?lock=${lockToken}`);
});
it('native empty receipt is distinct and permits another explicit claim', async () => {
  const f = fixture(true);
  claimNext.mockResolvedValue({ nothingToClaim: true });
  f.render().button?.onClick?.();
  await f.settle();
  expect(f.render().messages).toEqual(
    expect.arrayContaining([expect.stringContaining('Nothing in this queue')]),
  );
  expect(f.render().button?.disabled).toBe(false);
  f.render().button?.onClick?.();
  await f.settle();
  expect(claimNext).toHaveBeenCalledTimes(2);
  expect(assign).not.toHaveBeenCalled();
});
it('release transport loss holds duplicate gate and provides exact case reload', async () => {
  const f = fixture(false);
  releaseCase.mockRejectedValue(new Error('transport'));
  const click = f.render().button?.onClick;
  click?.();
  click?.();
  await f.settle();
  expect(releaseCase).toHaveBeenCalledExactlyOnceWith(caseId);
  expect(assign).not.toHaveBeenCalled();
  expect(f.render().button?.disabled).toBe(true);
  f.render().reload?.onClick?.();
  expect(reload).toHaveBeenCalledOnce();
  expect(releaseCase).toHaveBeenCalledOnce();
});
it('confirmed release navigates once without replay', async () => {
  const f = fixture(false);
  releaseCase.mockResolvedValue({ released: true });
  const click = f.render().button?.onClick;
  click?.();
  click?.();
  await f.settle();
  expect(releaseCase).toHaveBeenCalledExactlyOnceWith(caseId);
  expect(assign).toHaveBeenCalledExactlyOnceWith('/queues');
});
