import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import type { CommunityView } from '@/lib/types';
import {
  communitySettingsBase,
  communitySettingsBody,
  expectedCommunitySettings,
  sameCommunitySettings,
  type CommunitySettingsBase,
  type CommunitySettingsScope,
  type CommunitySettingsPatch,
} from '@/lib/community-settings-receipt';

type Form = typeof import('./SettingsForm').SettingsForm;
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
const owner = '11111111-1111-4111-8111-111111111111',
  id = '22222222-2222-4222-8222-222222222222';
const community: CommunityView = {
  id,
  ownerId: owner,
  slug: 'fixture-community',
  name: 'Before',
  description: 'Old details',
  category: 'Old category',
  visibility: 'PUBLIC',
  memberCount: 1,
  postCount: 0,
  approvalRequired: false,
  postApprovalRequired: true,
  memberInviteEnabled: true,
  viewerRole: 'OWNER',
  viewerRequestPending: false,
  viewerBanned: false,
  canRead: true,
  quarantined: false,
  createdAt: '2026-12-26T12:00:00Z',
};
const code = ts.transpileModule(
  readFileSync(new URL('./SettingsForm.tsx', import.meta.url), 'utf8'),
  {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
function nodes(node: ReactNode): ReactElement<Props>[] {
  if (!isValidElement<Props>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(nodes)];
}
function fixture() {
  let idx = 0,
    active = owner;
  const slots: unknown[] = [];
  const updateCommunity = vi.fn<
    (
      scope: CommunitySettingsScope,
      patch: CommunitySettingsPatch,
    ) => Promise<{
      ok: boolean;
      settings?: CommunitySettingsBase;
      unconfirmed?: boolean;
      error?: string;
    }>
  >((scope, patch) =>
    Promise.resolve({ ok: true, settings: expectedCommunitySettings(scope.base, patch) }),
  );
  const deps: Record<string, unknown> = {
    react: {
      useState: (initial: unknown) => {
        const i = idx++;
        if (!(i in slots))
          slots[i] = typeof initial === 'function' ? (initial as () => unknown)() : initial;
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
    '@/lib/community-settings-receipt': {
      communitySettingsBase,
      communitySettingsBody,
      expectedCommunitySettings,
      sameCommunitySettings,
    },
    '@/i18n/client': { useT: () => String },
    '@/app/_post/reactions': { useReactionViewer: () => active },
    '../../../communities/community-actions': { updateCommunity },
  };
  const exports = {} as { SettingsForm: Form };
  (
    compileFunction(code, ['exports', 'require']) as (
      mod: typeof exports,
      require: (k: string) => unknown,
    ) => void
  )(exports, (key) => {
    if (!(key in deps)) throw Error('Unexpected settings fixture ' + key);
    return deps[key];
  });
  return {
    updateCommunity,
    retire: () => {
      active = 'other';
    },
    render(source = community) {
      idx = 0;
      const all = nodes(exports.SettingsForm({ community: source, viewerId: owner }));
      const field = (name: string) =>
        all.find(({ props }) => props.id === 'community-' + name)?.props;
      const submit = all.find(
        ({ type, props }) => type === 'button' && props.type === 'submit',
      )?.props;
      const form = all.find(({ type }) => type === 'form')?.props;
      const checks = all.filter(({ type, props }) => type === 'input' && props.type === 'checkbox');
      return {
        name: field('name')?.value,
        description: field('description')?.value,
        category: field('category')?.value,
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
        error: all.find(({ props }) => props.role === 'alert')?.props.children,
        submit: async () => {
          form?.onSubmit?.({ preventDefault: vi.fn() });
          for (let i = 0; i < 8; i++) await Promise.resolve();
        },
      };
    },
  };
}
it('confirmed private sparse settings display exact normalized current state through known stale source; next save uses newer exact baseline and stale handler cannot replay', async () => {
  const f = fixture();
  f.render().private();
  f.render().change('description', ' ');
  f.render().disableInvites();
  const before = f.render();
  await before.submit();
  await before.submit();
  expect(f.updateCommunity).toHaveBeenCalledTimes(1);
  expect(f.updateCommunity.mock.calls[0]?.[1]).toEqual({
    visibility: 'PRIVATE',
    description: '',
    approvalRequired: true,
    memberInviteEnabled: false,
  });
  expect(f.render().checked).toEqual([true, false]);
  expect(f.render().description).toBe('');
  expect(f.render().disabled).toBe(true);
  f.render().change('category', 'New category');
  await f.render().submit();
  expect(f.updateCommunity.mock.calls[1]?.[0].base).toMatchObject({
    visibility: 'PRIVATE',
    approvalRequired: true,
    description: null,
    memberInviteEnabled: false,
    postApprovalRequired: true,
  });
  expect(f.updateCommunity.mock.calls[1]?.[1]).toEqual({ category: 'New category' });
});
it('loss or genuine changed owner settings preserves draft and locks review; actor retirement ignores stale handler', async () => {
  const f = fixture();
  f.updateCommunity.mockResolvedValueOnce({ ok: false, unconfirmed: true });
  f.render().change('name', 'Unknown draft');
  const before = f.render();
  await before.submit();
  await before.submit();
  const locked = f.render();
  expect(locked.name).toBe('Unknown draft');
  expect(locked.disabled).toBe(true);
  expect(locked.links).toContain('/c/fixture-community/manage');
  expect(f.updateCommunity).toHaveBeenCalledTimes(1);
  const g = fixture();
  g.render().change('name', 'Retained draft');
  const changed = g.render({ ...community, name: 'Newer source' });
  expect(changed.name).toBe('Retained draft');
  expect(changed.disabled).toBe(true);
  const retired = fixture();
  retired.render().change('name', 'Old account');
  const attempt = retired.render();
  retired.retire();
  expect(retired.render().disabled).toBe(true);
  await attempt.submit();
  expect(retired.updateCommunity).not.toHaveBeenCalled();
});
