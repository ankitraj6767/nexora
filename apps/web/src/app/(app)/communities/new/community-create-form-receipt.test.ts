import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import type { CommunityCreateDraft } from '@/lib/community-create-receipt';

type Form = typeof import('./CreateCommunityForm').CreateCommunityForm;
type Props = {
  children?: ReactNode;
  id?: string;
  type?: string;
  value?: string;
  checked?: boolean;
  disabled?: boolean;
  role?: string;
  href?: string;
  onChange?: (e: { target: { value: string; checked: boolean } }) => void;
  onSubmit?: (e: { preventDefault: () => void }) => void;
};
function nodes(node: ReactNode): ReactElement<Props>[] {
  if (!isValidElement<Props>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(nodes)];
}
const owner = '11111111-1111-4111-8111-111111111111',
  id = '22222222-2222-4222-8222-222222222222';
const code = ts.transpileModule(
  readFileSync(new URL('./CreateCommunityForm.tsx', import.meta.url), 'utf8'),
  {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
function fixture(result: {
  ok: boolean;
  communityId?: string;
  slug?: string;
  error?: string;
  unconfirmed?: boolean;
}) {
  let idx = 0,
    active = owner;
  const slots: unknown[] = [];
  const createCommunity = vi.fn<(draft: CommunityCreateDraft) => Promise<typeof result>>(() =>
    Promise.resolve(result),
  );
  const deps: Record<string, unknown> = {
    react: {
      useState: (initial: unknown) => {
        const i = idx++;
        if (!(i in slots)) slots[i] = initial;
        return [
          slots[i],
          (v: unknown) => {
            slots[i] = v;
          },
        ];
      },
      useRef: (current: unknown) => {
        const i = idx++;
        if (!(i in slots)) slots[i] = { current };
        return slots[i];
      },
      useEffect: (effect: () => void) => effect(),
    },
    'react/jsx-runtime': { jsx, jsxs, Fragment },
    '@/lib/communities': { visibilityExplanation: String, visibilityLabel: String },
    '@/i18n/client': { useT: () => String },
    '@/app/_post/reactions': { useReactionViewer: () => active },
    '../community-actions': { createCommunity },
  };
  const exports = {} as { CreateCommunityForm: Form };
  (
    compileFunction(code, ['exports', 'require']) as (
      mod: typeof exports,
      require: (key: string) => unknown,
    ) => void
  )(exports, (key) => {
    if (!(key in deps)) throw Error('Unexpected community form dependency ' + key);
    return deps[key];
  });
  return {
    createCommunity,
    retire: () => {
      active = 'other';
    },
    render() {
      idx = 0;
      const all = nodes(exports.CreateCommunityForm({ expectedViewerId: owner }));
      const field = (name: string) => all.find(({ props }) => props.id === 'new-' + name)?.props;
      const submit = all.find(
        ({ type, props }) => type === 'button' && props.type === 'submit',
      )?.props;
      const form = all.find(({ type }) => type === 'form')?.props;
      const checks = all.filter(({ type, props }) => type === 'input' && props.type === 'checkbox');
      return {
        name: field('name')?.value,
        slug: field('slug')?.value,
        disabled: !submit || !!submit.disabled,
        checked: checks.map((x) => x.props.checked),
        change: (name: string, value: string) =>
          field(name)?.onChange?.({ target: { value, checked: false } }),
        private: () =>
          all
            .find(({ props }) => props.type === 'radio' && props.value === 'PRIVATE')
            ?.props.onChange?.({ target: { value: 'PRIVATE', checked: true } }),
        disableInvites: () =>
          checks[1]?.props.onChange?.({ target: { value: '', checked: false } }),
        links: all.filter(({ type }) => type === 'a').map(({ props }) => props.href),
        invoke: async () => {
          form?.onSubmit?.({ preventDefault: vi.fn() });
          for (let i = 0; i < 8; i++) await Promise.resolve();
        },
      };
    },
  };
}

it('unknown private draft retains exact address and flags, locks stale handler and gives own-community review', async () => {
  const f = fixture({ ok: false, unconfirmed: true });
  f.render().change('name', 'Draft private');
  f.render().change('slug', 'private-draft');
  f.render().private();
  f.render().disableInvites();
  const before = f.render();
  expect(before.checked).toEqual([true, false]);
  await before.invoke();
  await before.invoke();
  expect(f.createCommunity).toHaveBeenCalledExactlyOnceWith({
    expectedViewerId: owner,
    slug: 'private-draft',
    name: 'Draft private',
    description: '',
    category: '',
    visibility: 'PRIVATE',
    approvalRequired: true,
    memberInviteEnabled: false,
  });
  const locked = f.render();
  expect(locked.name).toBe('Draft private');
  expect(locked.slug).toBe('private-draft');
  expect(locked.checked).toEqual([true, false]);
  expect(locked.disabled).toBe(true);
  expect(locked.links).toContain('/communities#mine-heading');
});
it('known exact permanent address remains link on failed native nav; wrong address and retired actor cannot navigate or replay', async () => {
  const f = fixture({ ok: true, communityId: id, slug: 'exact-address' });
  f.render().change('name', 'Draft');
  f.render().change('slug', 'exact-address');
  await f.render().invoke();
  expect(f.render().links).toEqual(['/c/exact-address']);
  expect(f.render().disabled).toBe(true);
  const g = fixture({ ok: true, communityId: id, slug: 'different-address' });
  g.render().change('slug', 'correct-address');
  g.render().change('name', 'Draft');
  await g.render().invoke();
  expect(g.render().links).toEqual(['/communities#mine-heading']);
  expect(g.render().disabled).toBe(true);
  const old = fixture({ ok: false, unconfirmed: true });
  old.render().change('slug', 'old-owner');
  old.render().change('name', 'Old draft');
  const before = old.render();
  old.retire();
  expect(old.render().disabled).toBe(true);
  await before.invoke();
  expect(old.createCommunity).not.toHaveBeenCalled();
});
