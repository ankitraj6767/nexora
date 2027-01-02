import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactNode, type ReactElement } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import { createTranslator } from '@/i18n/translate';
import en from '@/i18n/messages/en.json';
import hi from '@/i18n/messages/hi.json';
import type { InlineFollowResult, InlineFollowState } from './graph-inline-follow-actions';
type Component = typeof import('./GraphInlineFollow').GraphInlineFollow;
type Props = Parameters<Component>[0];
const owner = '11111111-1111-4111-8111-111111111111';
const target = '22222222-2222-4222-8222-222222222222';
const other = '33333333-3333-4333-8333-333333333333';
const state = (following: boolean, pending: boolean): InlineFollowResult => ({
  kind: 'ready',
  state: { following, pending },
});
const code = ts.transpileModule(
  readFileSync(new URL('./GraphInlineFollow.tsx', import.meta.url), 'utf8'),
  {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX,
      target: ts.ScriptTarget.ES2022,
    },
  },
).outputText;
function nodes(value: ReactNode): ReactElement<Record<string, unknown>>[] {
  if (!isValidElement<Record<string, unknown>>(value)) return [];
  return [value, ...Children.toArray(value.props.children as ReactNode).flatMap(nodes)];
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => {
    resolve = yes;
  });
  return { resolve, promise };
}
async function flush() {
  for (let i = 0; i < 8; i++) await Promise.resolve();
}
function mount(overrides: Partial<Props> = {}, locale: 'en' | 'hi' = 'en') {
  let props: Props = {
    owner,
    targetId: target,
    listOwnerId: other,
    list: 'followers',
    reviewHref: '/u/fixture_owner/followers',
    personLabel: 'Fixture Person',
    ...overrides,
  };
  let actor: string | undefined = owner;
  let cursor = 0;
  const slots: unknown[] = [];
  const effects: (() => void)[] = [];
  const cleanup: (() => void)[] = [];
  const read = vi.fn<(target: string, owner: string) => Promise<InlineFollowResult>>(() =>
    Promise.resolve(state(false, false)),
  );
  const write = vi.fn<
    (
      target: string,
      owner: string,
      operation: 'follow' | 'unfollow',
      expected: InlineFollowState,
    ) => Promise<InlineFollowResult>
  >(() => Promise.resolve(state(true, false)));
  const t = createTranslator(locale, locale === 'en' ? en : hi, en);
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    react: {
      useState(initial: unknown) {
        const i = cursor++;
        if (!(i in slots)) slots[i] = initial;
        return [
          slots[i],
          (value: unknown) => {
            slots[i] = value;
          },
        ];
      },
      useRef(initial: unknown) {
        const i = cursor++;
        if (!(i in slots)) slots[i] = { current: initial };
        return slots[i];
      },
      useLayoutEffect(effect: () => void | (() => void)) {
        const i = cursor++;
        if (!(i in slots)) {
          slots[i] = true;
          effects.push(() => {
            const close = effect();
            if (close) cleanup.push(close);
          });
        }
      },
    },
    '@/i18n/client': { useT: () => t },
    '@/app/_post/reactions': { useReactionViewer: () => actor },
    './graph-inline-follow-actions': { readGraphFollowState: read, changeGraphFollowState: write },
  };
  const compiled = {} as { GraphInlineFollow: Component };
  const load = compileFunction(code, ['exports', 'require']) as (
    out: typeof compiled,
    req: (name: string) => unknown,
  ) => void;
  load(compiled, (name) => {
    if (!(name in deps)) throw Error('Unexpected inline fixture ' + name);
    return deps[name];
  });
  function render() {
    cursor = 0;
    const tree = nodes(compiled.GraphInlineFollow(props));
    for (const effect of effects.splice(0)) effect();
    const button = tree.find((n) => n.type === 'button')?.props;
    return {
      tree,
      button,
      click: () => {
        expect(button).toBeDefined();
        expect(button?.disabled).toBe(false);
        (button?.onClick as () => void)();
      },
      text: (value: string) => tree.some((n) => n.props.children === value),
      link: tree.find((n) => n.type === 'a')?.props,
    };
  }
  render();
  return {
    render,
    read,
    write,
    t,
    setActor: (next: string | undefined) => {
      actor = next;
    },
    setProps: (next: Partial<Props>) => {
      props = { ...props, ...next };
    },
    unmount: () => {
      for (const close of cleanup) close();
    },
  };
}
async function review(f: ReturnType<typeof mount>) {
  expect(f.render().button?.children).toBe(f.t('graphList.followOptions'));
  f.render().click();
  await flush();
}
it('explicit selected lookup first; pending native follow remains distinct and stale old button cannot reverse it', async () => {
  const f = mount();
  expect(f.read).not.toHaveBeenCalled();
  expect(f.write).not.toHaveBeenCalled();
  const first = deferred<InlineFollowResult>();
  f.read.mockReturnValueOnce(first.promise);
  const initial = f.render();
  expect(initial.button?.['aria-label']).toBe('Follow options for Fixture Person');
  const open = initial.button?.onClick as () => void;
  open();
  open();
  expect(f.read).toHaveBeenCalledExactlyOnceWith(target, owner);
  first.resolve(state(false, false));
  await flush();
  const ready = f.render();
  expect(ready.button?.children).toBe(f.t('profile.publicActions.follow'));
  const follow = ready.button?.onClick as () => void;
  f.write.mockResolvedValueOnce(state(false, true));
  follow();
  follow();
  await flush();
  expect(f.write).toHaveBeenCalledExactlyOnceWith(target, owner, 'follow', {
    following: false,
    pending: false,
  });
  follow();
  await flush();
  expect(f.write).toHaveBeenCalledTimes(1);
  expect(f.render().text(f.t('profile.publicActions.requested'))).toBe(true);
  expect(f.render().button?.children).toBe(f.t('graphList.withdrawFollow'));
  f.write.mockResolvedValueOnce(state(false, false));
  f.render().click();
  await flush();
  expect(f.write.mock.calls[1]).toEqual([
    target,
    owner,
    'unfollow',
    { following: false, pending: true },
  ]);
  expect(f.render().button?.children).toBe(f.t('profile.publicActions.follow'));
});
it('confirmed unfollow on another list retains current row control, no inferred list removal', async () => {
  const f = mount({ list: 'friends' });
  f.read.mockResolvedValueOnce(state(true, false));
  await review(f);
  expect(f.render().text(f.t('profile.publicActions.following'))).toBe(true);
  f.write.mockResolvedValueOnce(state(false, false));
  f.render().click();
  await flush();
  expect(f.write).toHaveBeenCalledExactlyOnceWith(target, owner, 'unfollow', {
    following: true,
    pending: false,
  });
  expect(f.render().button?.children).toBe(f.t('profile.publicActions.follow'));
  expect(f.render().link).toBeUndefined();
});
it('own Following confirmed deletion retires actions and requires fresh ordinary list review, no replay', async () => {
  const f = mount({ list: 'following', listOwnerId: owner, reviewHref: '/u/owner/following' });
  f.read.mockResolvedValueOnce(state(true, false));
  await review(f);
  const old = f.render().button?.onClick as () => void;
  f.write.mockResolvedValueOnce(state(false, false));
  old();
  await flush();
  expect(f.render().button).toBeUndefined();
  expect(f.render().link?.href).toBe('/u/owner/following');
  expect(f.render().link?.children).toBe(f.t('graphList.reviewFollowing'));
  old();
  await flush();
  expect(f.write).toHaveBeenCalledTimes(1);
});
it.each(['unavailable', 'throw', 'inconsistent'])(
  'unknown %s write remains review-only; explicit current read required before any new intent',
  async (kind) => {
    const f = mount();
    await review(f);
    const old = f.render().button?.onClick as () => void;
    if (kind === 'throw') f.write.mockRejectedValueOnce(new Error('Synthetic lost receipt'));
    else
      f.write.mockResolvedValueOnce(
        kind === 'unavailable' ? { kind: 'unavailable' } : state(false, false),
      );
    old();
    await flush();
    expect(f.render().button?.children).toBe(f.t('graphList.reviewRelationship'));
    expect(f.render().text(f.t('graphList.relationshipReview'))).toBe(true);
    old();
    await flush();
    expect(f.write).toHaveBeenCalledTimes(1);
    f.read.mockResolvedValueOnce(state(true, false));
    f.render().click();
    await flush();
    expect(f.read).toHaveBeenCalledTimes(2);
    expect(f.render().button?.children).toBe(f.t('graphList.unfollow'));
    expect(f.write).toHaveBeenCalledTimes(1);
  },
);
it.each(['owner', 'row', 'list'])(
  'scope %s change while mutation settles never paints successor or permits another action',
  async (kind) => {
    const f = mount();
    await review(f);
    const pending = deferred<InlineFollowResult>();
    f.write.mockReturnValueOnce(pending.promise);
    const old = f.render().button?.onClick as () => void;
    old();
    if (kind === 'owner') f.setActor(other);
    else if (kind === 'row') f.setProps({ targetId: other });
    else f.setProps({ list: 'friends' });
    expect(f.render().button).toBeUndefined();
    pending.resolve(state(true, false));
    await flush();
    expect(f.render().button).toBeUndefined();
    old();
    await flush();
    expect(f.write).toHaveBeenCalledTimes(1);
  },
);
it('owner mismatch receipt and unmount during read both retire actions without follow', async () => {
  const f = mount();
  f.read.mockResolvedValueOnce({ kind: 'retired' });
  await review(f);
  expect(f.render().button).toBeUndefined();
  expect(f.write).not.toHaveBeenCalled();
  const g = mount();
  const pending = deferred<InlineFollowResult>();
  g.read.mockReturnValueOnce(pending.promise);
  g.render().click();
  g.unmount();
  pending.resolve(state(false, false));
  await flush();
  expect(g.write).not.toHaveBeenCalled();
});
it('unavailable native read never guesses Follow, explicit Hindi review works', async () => {
  const f = mount({}, 'hi');
  f.read.mockResolvedValueOnce({ kind: 'unavailable' });
  await review(f);
  expect(f.render().button?.children).toBe(f.t('graphList.reviewRelationship'));
  expect(f.write).not.toHaveBeenCalled();
  f.read.mockResolvedValueOnce(state(false, false));
  f.render().click();
  await flush();
  expect(f.render().button?.children).toBe(f.t('profile.publicActions.follow'));
});

it('native current reread reports a pending→active change, no stale Withdraw receipt or inverse action, requires explicit review', async () => {
  const f = mount();
  f.read.mockResolvedValueOnce(state(false, true));
  await review(f);
  const old = f.render().button?.onClick as () => void;
  f.write.mockResolvedValueOnce({ kind: 'changed' });
  old();
  await flush();
  expect(f.write).toHaveBeenCalledExactlyOnceWith(target, owner, 'unfollow', {
    following: false,
    pending: true,
  });
  expect(f.render().text(f.t('graphList.relationshipChanged'))).toBe(true);
  expect(f.render().button?.children).toBe(f.t('graphList.reviewRelationship'));
  old();
  await flush();
  expect(f.write).toHaveBeenCalledTimes(1);
  f.read.mockResolvedValueOnce(state(true, false));
  f.render().click();
  await flush();
  expect(f.render().button?.children).toBe(f.t('graphList.unfollow'));
  expect(f.write).toHaveBeenCalledTimes(1);
});
