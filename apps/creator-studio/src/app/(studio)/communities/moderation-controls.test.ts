import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactNode, type ReactElement } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { beforeEach, expect, it, vi } from 'vitest';
type Component = typeof import('./[communityId]/ModerationControls').JoinRequestControls;
type Props = {
  children?: ReactNode;
  type?: string;
  role?: string;
  onClick?: () => void;
  onChange?: (event: { target: { value: string } }) => void;
  value?: string;
  result?: { success?: string; error?: string; check?: true };
};
const communityId = '00000000-0000-4000-8000-000000000001',
  requestId = '00000000-0000-4000-8000-000000000002';
const approve = vi.fn(),
  deny = vi.fn();
const source = ts.transpileModule(
  readFileSync(new URL('./[communityId]/ModerationControls.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'ModerationControls.tsx',
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
const load = compileFunction(source, ['exports', 'require']) as (
  exports: { JoinRequestControls: Component },
  dependency: (name: string) => unknown,
) => void;
function elements(node: ReactNode): ReactElement<Props>[] {
  if (!isValidElement<Props>(node)) return [];
  // Outcome is a pure child: evaluate it to inspect the actual accessible live receipt.
  if (typeof node.type === 'function')
    return [node, ...elements((node.type as (props: Props) => ReactNode)(node.props))];
  return [node, ...Children.toArray(node.props.children).flatMap(elements)];
}
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
function fixture() {
  const hooks: unknown[] = [];
  let at = 0;
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    '../actions': { approveJoinRequest: approve, denyJoinRequest: deny },
    react: {
      useState: (initial: unknown) => {
        const slot = at++;
        if (!(slot in hooks)) hooks[slot] = initial;
        return [
          hooks[slot],
          (value: unknown) => {
            hooks[slot] = value;
          },
        ];
      },
      useRef: (initial: unknown) => {
        const slot = at++;
        if (!(slot in hooks)) hooks[slot] = { current: initial };
        return hooks[slot];
      },
      useTransition: () => [false, (callback: () => unknown) => callback()],
    },
  };
  const compiled = {} as { JoinRequestControls: Component };
  load(compiled, (name) => {
    if (!(name in deps)) throw new Error(name);
    return deps[name];
  });
  function render() {
    at = 0;
    const nodes = elements(
      compiled.JoinRequestControls({ communityId, requestId, applicant: 'Synthetic' }),
    );
    return {
      click: (label: string) => {
        const fn = nodes.find((n) => n.type === 'button' && n.props.children === label)?.props
          .onClick;
        if (!fn) throw new Error(label);
        fn();
      },
      note: (value: string) =>
        nodes.find((n) => n.type === 'textarea')?.props.onChange?.({ target: { value } }),
      hasButton: (label: string) =>
        nodes.some((n) => n.type === 'button' && n.props.children === label),
      status: nodes.find((n) => n.props.role === 'status')?.props.children,
      error: nodes.find((n) => n.props.role === 'alert')?.props.children,
    };
  }
  return { render };
}
beforeEach(() => vi.resetAllMocks());
it('requires confirmation, cancellation is inert and double confirm sends one approve', async () => {
  const view = fixture();
  view.render().click('Approve');
  view.render().click('Cancel');
  expect(approve).not.toHaveBeenCalled();
  view.render().click('Approve');
  approve.mockResolvedValue({ success: 'Approved. They are now a member.' });
  const same = view.render();
  same.click('Confirm approve');
  same.click('Confirm approve');
  await settle();
  expect(approve).toHaveBeenCalledExactlyOnceWith(communityId, requestId);
  expect(view.render().status).toBe('Approved. They are now a member.');
  expect(view.render().hasButton('Refresh queue')).toBe(true);
});
it('ambiguous denial keeps exact submitted private note and only permits read-only queue refresh', async () => {
  const view = fixture();
  view.render().click('Deny');
  view.render().note('Synthetic private note');
  deny.mockRejectedValue(Error('transport'));
  view.render().click('Confirm deny');
  await settle();
  expect(deny).toHaveBeenCalledExactlyOnceWith(communityId, requestId, 'Synthetic private note');
  expect(view.render().error).toContain('could not be confirmed');
  expect(view.render().status).toBeUndefined();
  expect(view.render().hasButton('Check current queue')).toBe(true);
  expect(view.render().hasButton('Confirm deny')).toBe(false);
});
