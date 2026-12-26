import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactNode, type ReactElement } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import * as receipt from '@/lib/community-rule-receipt';
import type { CommunityRuleView } from '@/lib/types';
type Editor = typeof import('./RulesEditor').RulesEditor;
type ReviewEvent = {
  button: number;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  preventDefault: () => void;
};
type Props = {
  children?: ReactNode;
  id?: string;
  disabled?: boolean;
  value?: string;
  role?: string;
  href?: string;
  'aria-label'?: string;
  type?: string;
  onClick?: (event?: ReviewEvent) => void;
  onChange?: (event: { target: { value: string } }) => void;
  onSubmit?: (event: { preventDefault: () => void }) => void;
};
const code = ts.transpileModule(
  readFileSync(new URL('./RulesEditor.tsx', import.meta.url), 'utf8'),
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
const one = { id: '33333333-3333-4333-8333-333333333333', sortOrder: 1, title: 'First' },
  three = { id: '44444444-4444-4444-8444-444444444444', sortOrder: 3, title: 'Third' },
  base = [one, three];
function nodes(node: ReactNode): ReactElement<Props>[] {
  if (!isValidElement<Props>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(nodes)];
}
function fixture(original: CommunityRuleView[] | null = base) {
  let index = 0,
    active = viewerId,
    manageLock = false;
  const slots: unknown[] = [];
  const addRule = vi.fn(() =>
    Promise.resolve({
      ok: true,
      rule: { id: '55555555-5555-4555-8555-555555555555', sortOrder: 4, title: 'Fourth' },
    }),
  );
  const editRule = vi.fn<
    (
      scope: receipt.RuleScope,
      id: string,
      draft: receipt.RuleDraft,
    ) => Promise<{ ok: boolean; rule?: CommunityRuleView; unconfirmed?: boolean }>
  >((_, id, draft) =>
    Promise.resolve({
      ok: true,
      rule: {
        id,
        sortOrder: 3,
        title: draft.title,
        ...(draft.description ? { description: draft.description } : {}),
      },
    }),
  );
  const removeRule = vi.fn(() => Promise.resolve({ ok: true }));
  const refresh = vi.fn();
  const reload = vi.fn(),
    replaceState = vi.fn();
  const manage = {
    begin: () => {
      if (manageLock) return false;
      manageLock = true;
      return true;
    },
    release: () => {
      manageLock = false;
    },
  };
  const deps: Record<string, unknown> = {
    react: {
      useState: (initial: unknown) => {
        const i = index++;
        if (!(i in slots))
          slots[i] = typeof initial === 'function' ? (initial as () => unknown)() : initial;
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
      useEffect: (effect: () => void) => effect(),
    },
    'react/jsx-runtime': { jsx, jsxs, Fragment },
    'next/navigation': { useRouter: () => ({ refresh }) },
    '@/i18n/client': {
      useT: () => (key: string, args?: Record<string, unknown>) =>
        args ? key + ':' + Object.values(args).join(',') : key,
    },
    '@/app/_post/reactions': { useReactionViewer: () => active },
    '@/lib/community-rule-receipt': receipt,
    '../../../communities/community-actions': { addRule, editRule, removeRule },
    './CommunityManageScope': { useCommunityManageScope: () => manage },
  };
  const exports = {} as { RulesEditor: Editor };
  (
    compileFunction(code, ['exports', 'require', 'window']) as (
      mod: typeof exports,
      require: (key: string) => unknown,
      win: {
        history: { state: unknown; replaceState: typeof replaceState };
        location: { reload: typeof reload };
      },
    ) => void
  )(
    exports,
    (key) => {
      if (!(key in deps)) throw Error('Unexpected fixture ' + key);
      return deps[key];
    },
    { history: { state: null, replaceState }, location: { reload } },
  );
  return {
    addRule,
    editRule,
    removeRule,
    refresh,
    reload,
    replaceState,
    swap: () => {
      active = 'other';
    },
    render(source = original) {
      index = 0;
      const all = nodes(
        exports.RulesEditor({ communityId, slug: 'fixture-rules', viewerId, rules: source }),
      );
      const field = (id: string) => all.find((el) => el.props.id === id)?.props;
      const form = all.find((el) => el.type === 'form')?.props;
      const button = (label: string) =>
        all.find((el) => el.type === 'button' && el.props['aria-label'] === label)?.props;
      return {
        list: all
          .filter((el) => el.type === 'h3')
          .map((el) => Children.toArray(el.props.children).at(-1)),
        locked: all.find((el) => el.type === 'fieldset')?.props.disabled,
        value: field('rule-title')?.value,
        alert: all.some((el) => el.props.role === 'alert'),
        review: all.some(
          (el) =>
            el.type === 'a' && el.props.href === '/c/fixture-rules/manage#rules-editor-heading',
        ),
        reviewClick: (event: ReviewEvent) =>
          all
            .find(
              (el) =>
                el.type === 'a' && el.props.href === '/c/fixture-rules/manage#rules-editor-heading',
            )
            ?.props.onClick?.(event),
        setTitle: (value: string) => field('rule-title')?.onChange?.({ target: { value } }),
        edit: () => button('communityManage.rules.editLabel:3,Third')?.onClick?.(),
        submit: async () => {
          form?.onSubmit?.({ preventDefault: vi.fn() });
          for (let i = 0; i < 8; i++) await Promise.resolve();
        },
      };
    },
  };
}
it('exact add receipt stays locally visible while old source is held; stale handler cannot repeat', async () => {
  const f = fixture();
  f.render().setTitle('Fourth');
  const submit = f.render();
  await submit.submit();
  await submit.submit();
  expect(f.addRule).toHaveBeenCalledTimes(1);
  expect(f.refresh).toHaveBeenCalledTimes(1);
  expect(f.render().list).toEqual(['First', 'Third', 'Fourth']);
});
it('edit receipt remains visible under stale source and original sort gap', async () => {
  const f = fixture();
  f.render().edit();
  f.render().setTitle('Third revised');
  await f.render().submit();
  expect(f.editRule).toHaveBeenCalledWith(expect.objectContaining({ viewerId, base }), three.id, {
    title: 'Third revised',
    description: '',
  });
  expect(f.render().list).toEqual(['First', 'Third revised']);
});
it('lost edit preserves exact draft, freezes old actions, no replay; retired actor hides all', async () => {
  const f = fixture();
  f.editRule.mockResolvedValueOnce({ ok: false, unconfirmed: true });
  f.render().edit();
  f.render().setTitle('Third lost');
  const submit = f.render();
  await submit.submit();
  await submit.submit();
  expect(f.editRule).toHaveBeenCalledTimes(1);
  expect(f.refresh).not.toHaveBeenCalled();
  expect(f.render()).toMatchObject({
    value: 'Third lost',
    locked: true,
    alert: true,
    review: true,
  });
  f.swap();
  expect(f.render().list).toEqual([]);
});
it('unavailable read does not render fake empty list or create controls', () => {
  const f = fixture(null);
  expect(f.render()).toMatchObject({ list: [], alert: true, review: true, value: undefined });
  expect(f.addRule).not.toHaveBeenCalled();
});

it('explicit uncertain review triggers an ordinary fresh reload with the same review fragment and never replays', async () => {
  const f = fixture();
  f.editRule.mockResolvedValueOnce({ ok: false, unconfirmed: true });
  f.render().edit();
  f.render().setTitle('Third lost');
  await f.render().submit();
  const preventDefault = vi.fn(),
    event = {
      button: 0,
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      preventDefault,
    };
  f.render().reviewClick({ ...event, ctrlKey: true });
  expect(f.reload).not.toHaveBeenCalled();
  expect(preventDefault).not.toHaveBeenCalled();
  f.render().reviewClick(event);
  expect(preventDefault).toHaveBeenCalledTimes(1);
  expect(f.replaceState).toHaveBeenCalledExactlyOnceWith(
    null,
    '',
    '/c/fixture-rules/manage#rules-editor-heading',
  );
  expect(f.reload).toHaveBeenCalledTimes(1);
  expect(f.editRule).toHaveBeenCalledTimes(1);
  expect(f.render().locked).toBe(true);
});
