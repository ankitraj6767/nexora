import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import type { ModerationScope } from '@/lib/community-moderation-receipt';
import type { AnnouncementSelection } from '@/lib/community-announcement-receipt';
type Node = {
  type: unknown;
  props: {
    children?: unknown;
    role?: string;
    disabled?: boolean;
    value?: unknown;
    onClick?: () => void;
    onSubmit?: (event: { preventDefault: () => void }) => void;
    onChange?: (event: { target: { value: string } }) => void;
    href?: string;
    target?: string;
  };
};
type ControlContext = {
  begin: () => boolean;
  release: () => void;
  settle: (confirmed: boolean) => void;
};
const scope: ModerationScope = {
  communityId: 'fixture',
  slug: 'fixture',
  viewerId: 'viewer',
  viewerRole: 'MODERATOR',
};
const selected: AnnouncementSelection = {
  id: 'notice',
  body: 'Selected notice',
  createdAt: '2026-12-26T00:00:00Z',
  pinnedUntil: null,
};
function nodes(v: unknown): Node[] {
  if (Array.isArray(v)) return v.flatMap(nodes);
  if (!v || typeof v !== 'object' || !('type' in v) || !('props' in v)) return [];
  const n = v as Node;
  return [n, ...nodes(n.props.children)];
}
function source(file: string) {
  return ts.transpileModule(readFileSync(new URL(file, import.meta.url), 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
}
function fixture(result: { ok: boolean; unconfirmed?: boolean; error?: string }) {
  let index = 0,
    actor = scope.viewerId;
  const slots: unknown[] = [],
    begin = vi.fn(() => true),
    settle = vi.fn(),
    release = vi.fn(),
    reload = vi.fn();
  const postAnnouncement = vi.fn<(scope: ModerationScope, body: string) => Promise<typeof result>>(
    () => Promise.resolve(result),
  );
  const removeAnnouncement = vi.fn<
    (scope: ModerationScope, selected: AnnouncementSelection) => Promise<typeof result>
  >(() => Promise.resolve(result));
  const jsx = (type: unknown, props: Node['props']) => ({ type, props });
  const context = { begin, settle, release };
  const deps: Record<string, unknown> = {
    react: {
      createContext: () => ({ Provider: Symbol('provider') }),
      useContext: () => context,
      useState: (initial: unknown) => {
        const i = index++;
        if (!(i in slots)) slots[i] = initial;
        return [
          slots[i],
          (v: unknown) => {
            slots[i] = v;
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
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: Symbol('fragment') },
    '@/i18n/client': { useT: () => String },
    '@/app/_post/reactions': { useReactionViewer: () => actor },
    './AnnouncementScope': { useAnnouncementScope: () => context },
    '@/app/(app)/communities/community-announcement-actions': {
      postAnnouncement,
      removeAnnouncement,
    },
  };
  function load<T>(file: string, exports: T): T {
    (
      compileFunction(source(file), ['exports', 'require', 'window']) as (
        mod: T,
        require: (key: string) => unknown,
        win: { location: { reload: typeof reload } },
      ) => void
    )(
      exports,
      (key) => {
        if (!(key in deps)) throw Error('Unexpected fixture ' + key);
        return deps[key];
      },
      { location: { reload } },
    );
    return exports;
  }
  const provider = load('./AnnouncementScope.tsx', {} as typeof import('./AnnouncementScope'));
  const composer = load(
    './AnnouncementComposer.tsx',
    {} as typeof import('./AnnouncementComposer'),
  );
  const actions = load('./AnnouncementActions.tsx', {} as typeof import('./AnnouncementActions'));
  return {
    postAnnouncement,
    removeAnnouncement,
    settle,
    reload,
    swap: () => {
      actor = 'other';
    },
    provider() {
      index = 0;
      return provider.CommunityAnnouncementScope({
        scope,
        children: 'Last known notice and draft',
      }) as unknown as Node;
    },
    composer() {
      index = 0;
      const tree = nodes(composer.AnnouncementComposer({ scope }));
      return {
        empty: tree.length === 0,
        value: tree.find((n) => n.type === 'textarea')?.props.value,
        disabled: tree.find((n) => n.type === 'textarea')?.props.disabled,
        fill: (value: string) =>
          tree.find((n) => n.type === 'textarea')?.props.onChange?.({ target: { value } }),
        submit: async () => {
          tree.find((n) => n.type === 'form')?.props.onSubmit?.({ preventDefault: vi.fn() });
          for (let i = 0; i < 8; i++) await Promise.resolve();
        },
      };
    },
    actions() {
      index = 0;
      const tree = nodes(actions.AnnouncementActions({ scope, selected }));
      return {
        empty: tree.length === 0,
        open: () => tree.find((n) => n.type === 'button')?.props.onClick?.(),
        submit: async () => {
          tree.find((n) => n.type === 'button')?.props.onClick?.();
          for (let i = 0; i < 8; i++) await Promise.resolve();
        },
      };
    },
  };
}
it('unknown shared scope retains last known content/draft in disabled fieldset and explicit fresh review, no second action', () => {
  const f = fixture({ ok: false, unconfirmed: true }),
    first = f.provider(),
    ctx = first.props.value as ControlContext;
  expect(ctx.begin()).toBe(true);
  expect(ctx.begin()).toBe(false);
  ctx.settle(false);
  expect(ctx.begin()).toBe(false);
  const tree = nodes(f.provider());
  expect(tree.find((n) => n.type === 'fieldset')?.props.disabled).toBe(true);
  expect(JSON.stringify(tree)).toContain('Last known notice and draft');
  expect(tree.find((n) => n.type === 'a')?.props).toMatchObject({
    href: '/c/fixture#announcements-heading',
    target: '_blank',
  });
  f.swap();
  expect(JSON.stringify(f.provider())).not.toContain('Last known notice and draft');
});
it.each([true, false])(
  'exact native create receipt known=%s only clears known draft and never replays',
  async (ok) => {
    const f = fixture(ok ? { ok: true } : { ok: false, unconfirmed: true });
    f.composer().fill('Draft notice');
    const submit = f.composer();
    await submit.submit();
    await submit.submit();
    expect(f.postAnnouncement).toHaveBeenCalledExactlyOnceWith(scope, 'Draft notice');
    expect(f.settle).toHaveBeenCalledExactlyOnceWith(ok);
    expect(f.reload).toHaveBeenCalledTimes(ok ? 1 : 0);
    expect(f.composer().value).toBe(ok ? '' : 'Draft notice');
    if (!ok) expect(f.composer().disabled).toBe(true);
  },
);
it('selected exact removal confirms explicitly; uncertain locks no replay and no success navigation', async () => {
  const f = fixture({ ok: false, unconfirmed: true });
  f.actions().open();
  expect(f.removeAnnouncement).not.toHaveBeenCalled();
  const confirm = f.actions();
  await confirm.submit();
  await confirm.submit();
  expect(f.removeAnnouncement).toHaveBeenCalledExactlyOnceWith(scope, selected);
  expect(f.settle).toHaveBeenCalledExactlyOnceWith(false);
  expect(f.reload).not.toHaveBeenCalled();
});
it('retired actor captured composer and removal cannot invoke old mutation', async () => {
  const f = fixture({ ok: true });
  f.actions().open();
  const confirm = f.actions();
  f.swap();
  expect(f.actions().empty).toBe(true);
  await confirm.submit();
  expect(f.removeAnnouncement).not.toHaveBeenCalled();
});
