import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactNode, type ReactElement } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
type Props = { children?: ReactNode; href?: string; name?: string };
function elements(node: ReactNode): ReactElement<Props>[] {
  if (!isValidElement<Props>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(elements)];
}
it('password recovery guidance points to existing ordinary main app action without new links or authentication', () => {
  const signIn = vi.fn();
  const code = ts.transpileModule(
    readFileSync(new URL('./LoginForm.tsx', import.meta.url), 'utf8'),
    {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
      },
    },
  ).outputText;
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    react: { useActionState: () => [{}, signIn, false] },
    './actions': { signIn },
    './CreatorMfaForm': { CreatorMfaForm: 'fixture-mfa' },
    '@nexora/design-tokens': { brand: { name: 'Synthetic brand' } },
  };
  const out = {} as { LoginForm: typeof import('./LoginForm').LoginForm };
  (
    compileFunction(code, ['exports', 'require']) as (
      out: object,
      dep: (name: string) => unknown,
    ) => void
  )(out, (name) => {
    if (!(name in deps)) throw Error(name);
    return deps[name];
  });
  const nodes = elements(out.LoginForm({ passkeysAvailable: true }));
  const copy = nodes
    .filter((node) => node.type === 'p')
    .map((node) => node.props.children)
    .filter((value): value is string => typeof value === 'string')
    .join(' ');
  expect(copy).toContain(
    'Forgot your password? Use Forgot password on the main app’s sign-in screen',
  );
  expect(copy).toContain('If you have a second factor enrolled, you will still need it here.');
  expect(nodes.some((node) => node.props.href !== undefined)).toBe(false);
  expect(nodes.some((node) => node.props.name === 'password')).toBe(true);
  expect(signIn).not.toHaveBeenCalled();
});
