import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { beforeEach, expect, it, vi } from 'vitest';
import type { ActionResult } from '@/lib/action-result';
type Component = typeof import('./NoteAction').NoteAction;
type Props = {
  children?: ReactNode;
  label?: string;
  id?: string;
  value?: string;
  onChange?: (event: { target: { value: string } }) => void;
  onConfirm?: () => Promise<void>;
};
const guard = vi.fn(),
  run = vi.fn(),
  onDone = vi.fn(),
  onSettled = vi.fn();
const note = 'Synthetic staff justification retained';
const source = ts.transpileModule(
  readFileSync(new URL('./NoteAction.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'NoteAction.tsx',
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
const load = compileFunction(source, ['exports', 'require']) as (
  exports: { NoteAction: Component },
  dependency: (name: string) => unknown,
) => void;
function elements(node: ReactNode): ReactElement<Props>[] {
  if (!isValidElement<Props>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(elements)];
}
function fixture(withObserver = true) {
  const hooks: unknown[] = [];
  let at = 0;
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    './Confirm': { ConfirmButton: 'fixture-confirm', Feedback: 'fixture-feedback' },
    './StepUp': { useStepUp: () => ({ guard, prompt: null }) },
    react: {
      useId: () => 'fixture',
      useState: (value: unknown) => {
        const i = at++;
        if (!(i in hooks)) hooks[i] = value;
        return [
          hooks[i],
          (v: unknown) => {
            hooks[i] = v;
          },
        ];
      },
    },
  };
  const exports = {} as { NoteAction: Component };
  load(exports, (name) => {
    if (!(name in deps)) throw Error(name);
    return deps[name];
  });
  return {
    render: () => {
      at = 0;
      const nodes = elements(
        exports.NoteAction({
          label: 'Synthetic decision',
          title: 'Confirm synthetic',
          confirmLabel: 'Confirm',
          minLength: 20,
          maxLength: 500,
          consequence: 'Synthetic only',
          run,
          onDone,
          onSettled: withObserver ? onSettled : undefined,
          stepUp: true,
        }),
      );
      return {
        note: nodes.find((n) => n.props.id === 'fixture-note')?.props,
        confirm: nodes.find((n) => n.type === 'fixture-confirm')?.props,
      };
    },
  };
}
beforeEach(() => vi.resetAllMocks());
it('optional observer receives generic factor uncertainty and note stays for readback, no mutation retry', async () => {
  const f = fixture();
  f.render().note?.onChange?.({ target: { value: note } });
  const result = { actionUnconfirmed: true, error: 'Synthetic unconfirmed factor' };
  guard.mockResolvedValue(result);
  await f.render().confirm?.onConfirm?.();
  expect(onSettled).toHaveBeenCalledExactlyOnceWith(result);
  expect(onDone).not.toHaveBeenCalled();
  expect(run).not.toHaveBeenCalled();
  expect(f.render().note?.value).toBe(note);
});
it('existing caller without observer retains default success behavior and clears only confirmed note', async () => {
  const f = fixture(false);
  f.render().note?.onChange?.({ target: { value: note } });
  guard.mockImplementation((action: () => Promise<ActionResult>) => action());
  run.mockResolvedValue({ success: 'Synthetic confirmation' });
  await f.render().confirm?.onConfirm?.();
  expect(run).toHaveBeenCalledExactlyOnceWith(note);
  expect(onDone).toHaveBeenCalledExactlyOnceWith({ success: 'Synthetic confirmation' });
  expect(onSettled).not.toHaveBeenCalled();
  expect(f.render().note?.value).toBe('');
});
