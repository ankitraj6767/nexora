import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactNode, type ReactElement } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { beforeEach, expect, it, vi } from 'vitest';
import type { AcceptState } from './actions';
type Component = typeof import('./AcceptForm').AcceptForm;
type Action = (state: AcceptState, data: FormData) => Promise<AcceptState>;
type Props = {
  children?: ReactNode;
  action?: (data: FormData) => Promise<void>;
  disabled?: boolean;
  href?: string;
};
const accept = vi.fn(),
  switchAccount = vi.fn();
const source = ts.transpileModule(
  readFileSync(new URL('./AcceptForm.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'AcceptForm.tsx',
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
const load = compileFunction(source, ['exports', 'require']) as (
  exports: { AcceptForm: Component },
  dep: (name: string) => unknown,
) => void;
function elements(node: ReactNode): ReactElement<Props>[] {
  if (!isValidElement<Props>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(elements)];
}
function fixture() {
  let state: AcceptState = {};
  let serial = Promise.resolve();
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': { default: 'fixture-link' },
    '@/lib/format': { humanise: (v: string) => v, shortId: (v: string) => v.slice(0, 8) },
    './actions': { acceptInvitation: accept, switchAccount },
    react: {
      useActionState: (callback: Action) => [
        state,
        (data: FormData) => {
          serial = serial.then(async () => {
            state = await callback(state, data);
          });
          return serial;
        },
        false,
      ],
    },
  };
  const exports = {} as { AcceptForm: Component };
  load(exports, (n) => {
    if (!(n in deps)) throw Error(n);
    return deps[n];
  });
  return {
    render: () => {
      const nodes = elements(exports.AcceptForm({ handle: 'synthetic' }));
      return {
        forms: nodes.filter((n) => n.type === 'form').map((n) => n.props),
        button: nodes.find((n) => n.type === 'button' && n.props.children === 'Accept invitation')
          ?.props,
        access: nodes.some((n) => n.type === 'fixture-link' && n.props.href === '/'),
        copy: nodes
          .flatMap((n) =>
            Children.toArray(n.props.children).filter((v): v is string => typeof v === 'string'),
          )
          .join(' '),
      };
    },
  };
}
beforeEach(() => vi.resetAllMocks());
it('queued duplicate submits after exact confirmed acceptance never send a second write', async () => {
  const f = fixture();
  accept.mockResolvedValue({
    accepted: {
      invitationId: '00000000-0000-4000-8000-000000000001',
      role: 'MODERATOR',
      outcome: 'GRANTED',
    },
    success: 'Accepted',
  });
  const form = f.render().forms[0]?.action;
  await Promise.all([form?.(new FormData()), form?.(new FormData())]);
  expect(accept).toHaveBeenCalledOnce();
  expect(f.render().access).toBe(true);
  expect(f.render().button).toBeUndefined();
});
it('lost browser transport disables acceptance and offers read-only current access without replay', async () => {
  const f = fixture();
  accept.mockRejectedValue(new Error('transport'));
  const form = f.render().forms[0]?.action;
  await Promise.all([form?.(new FormData()), form?.(new FormData())]);
  expect(accept).toHaveBeenCalledOnce();
  expect(f.render().button?.disabled).toBe(true);
  expect(f.render().copy).toContain('could not be confirmed');
  expect(f.render().access).toBe(true);
  expect(switchAccount).not.toHaveBeenCalled();
});
