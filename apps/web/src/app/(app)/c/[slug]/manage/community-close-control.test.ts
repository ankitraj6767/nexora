import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactNode, type ReactElement } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { expect, it } from 'vitest';
type Scope = typeof import('./CommunityManageScope').CommunityManageScope;
type Context = NonNullable<
  ReturnType<typeof import('./CommunityManageScope').useCommunityManageScope>
>;
type Props = {
  children?: ReactNode;
  disabled?: boolean;
  role?: string;
  href?: string;
  value?: Context;
};
const code = ts.transpileModule(
  readFileSync(new URL('./CommunityManageScope.tsx', import.meta.url), 'utf8'),
  {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
const viewerId = '11111111-1111-4111-8111-111111111111',
  communityId = '22222222-2222-4222-8222-222222222222';
function nodes(node: ReactNode): ReactElement<Props>[] {
  if (!isValidElement<Props>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(nodes)];
}
function fixture() {
  let index = 0,
    active = viewerId;
  const slots: unknown[] = [];
  const Provider = () => null;
  const deps: Record<string, unknown> = {
    react: {
      createContext: () => ({ Provider }),
      useContext: () => null,
      useState: (initial: unknown) => {
        const i = index++;
        if (!(i in slots)) slots[i] = initial;
        return [
          slots[i],
          (value: unknown) => {
            slots[i] = value;
          },
        ];
      },
      useRef: (current: unknown) => {
        const i = index++;
        if (!(i in slots)) slots[i] = { current };
        return slots[i];
      },
    },
    'react/jsx-runtime': { jsx, jsxs, Fragment },
    '@/i18n/client': { useT: () => String },
    '@/app/_post/reactions': { useReactionViewer: () => active },
  };
  const exports = {} as { CommunityManageScope: Scope };
  (
    compileFunction(code, ['exports', 'require']) as (
      mod: typeof exports,
      require: (k: string) => unknown,
    ) => void
  )(exports, (key) => {
    if (!(key in deps)) throw Error('Unexpected fixture ' + key);
    return deps[key];
  });
  return {
    swap() {
      active = 'other';
    },
    render() {
      index = 0;
      const all = nodes(
        exports.CommunityManageScope({
          communityId,
          slug: 'fixture-close',
          viewerId,
          children: jsx('article', { children: 'Old owner settings and rules' }),
        }),
      );
      return {
        context: all[0]?.props.value,
        old: all.some((n) => n.type === 'article'),
        disabled: all.find((n) => n.type === 'fieldset')?.props.disabled,
        role: all.find((n) => n.props.role)?.props.role,
        copy: all.find((n) => n.type === 'p')?.props.children,
        link: all.find((n) => n.type === 'a')?.props.href,
      };
    },
  };
}
it.each([true, false])(
  'confirmed=%s retires the complete old owner subtree; stale callbacks cannot reopen it',
  (confirmed) => {
    const f = fixture(),
      scope = f.render().context!;
    expect(f.render().old).toBe(true);
    expect(scope.begin()).toBe(true);
    expect(scope.begin()).toBe(false);
    expect(f.render().disabled).toBe(true);
    scope.retire(confirmed);
    scope.release();
    expect(scope.begin()).toBe(false);
    expect(f.render()).toMatchObject({
      old: false,
      role: confirmed ? 'status' : 'alert',
      copy: confirmed
        ? 'communityManage.danger.closedConfirmed'
        : 'communityManage.danger.closeUnconfirmed',
      link: '/communities#mine-heading',
    });
  },
);
it('definite refusal releases only the current old subtree; owner swap permanently retires', () => {
  const f = fixture(),
    scope = f.render().context!;
  expect(scope.begin()).toBe(true);
  scope.release();
  expect(f.render().disabled).toBe(false);
  expect(scope.begin()).toBe(true);
  f.swap();
  expect(f.render()).toMatchObject({
    old: false,
    role: 'alert',
    copy: 'common.genericError',
    link: '/communities#mine-heading',
  });
  scope.release();
  scope.retire(true);
  expect(scope.begin()).toBe(false);
  expect(f.render().old).toBe(false);
});
