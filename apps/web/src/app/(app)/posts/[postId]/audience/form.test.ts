import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import en from '@/i18n/messages/en.json';
import { createTranslator } from '@/i18n/translate';
import { audienceText } from '@/lib/format';
import * as receipt from '@/lib/standalone-audience';
import type { StandaloneAudience } from '@/lib/standalone-audience';
import type { AudienceRead, AudienceSave } from './actions';
type Component = typeof import('./StandaloneAudienceForm').StandaloneAudienceForm;
type Props = {
  children?: ReactNode;
  name?: string;
  value?: string;
  type?: string;
  role?: string;
  disabled?: boolean;
  onChange?: (event: { target: { value: string } }) => void;
  onClick?: () => void;
};
const post = '11111111-1111-4111-8111-111111111111',
  owner = '22222222-2222-4222-8222-222222222222',
  binding = 'fixture-binding';
const revision = 'a'.repeat(64),
  changedRevision = 'b'.repeat(64);
const initial = 'FRIENDS' as const,
  t = createTranslator('en', en);
const code = ts.transpileModule(
  readFileSync(new URL('./StandaloneAudienceForm.tsx', import.meta.url), 'utf8'),
  {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
const load = compileFunction(code, ['exports', 'require', 'window']) as (
  exports: { StandaloneAudienceForm: Component },
  find: (name: string) => unknown,
  window: unknown,
) => void;
function elements(node: ReactNode): ReactElement<Props>[] {
  if (!isValidElement<Props>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(elements)];
}
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
const key = (suffix: 'continue' | 'save' | 'review' | 'editAgain' | 'unconfirmed') =>
  t(`post.standaloneAudience.${suffix}`);
function text(
  key:
    | 'current'
    | 'lastKnown'
    | 'confirm'
    | 'requested'
    | 'reviewed'
    | 'saved'
    | 'narrower'
    | 'unchanged',
  audience: StandaloneAudience,
) {
  return t(`post.standaloneAudience.${key}`, { audience: audienceText(t, audience) });
}
function fixture() {
  const slots: unknown[] = [];
  let index = 0,
    effect: (() => () => void) | undefined,
    cleanup: (() => void) | undefined;
  const save =
      vi.fn<
        (
          _post: string,
          _owner: string,
          _binding: string,
          _expected: StandaloneAudience,
          _requested: StandaloneAudience,
          _revision: string,
        ) => Promise<AudienceSave>
      >(),
    read = vi.fn<(_post: string, _owner: string, _binding: string) => Promise<AudienceRead>>();
  const location = { href: `https://fixture.invalid/posts/${post}/audience` };
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    '@/i18n/client': { useT: () => t },
    '@/lib/format': { audienceText },
    '@/lib/standalone-audience': receipt,
    './actions': { readStandaloneAudience: read, saveStandaloneAudience: save },
    react: {
      useState: (initial: unknown) => {
        const at = index++;
        if (!(at in slots)) slots[at] = initial;
        return [
          slots[at],
          (value: unknown) => {
            slots[at] = value;
          },
        ];
      },
      useRef: (initial: unknown) => {
        const at = index++;
        if (!(at in slots)) slots[at] = { current: initial };
        return slots[at];
      },
      useEffect: (fn: () => () => void) => {
        effect ??= fn;
      },
    },
  };
  const actual = {} as { StandaloneAudienceForm: Component };
  load(
    actual,
    (name) => {
      if (!(name in deps)) throw Error('Unexpected dependency ' + name);
      return deps[name];
    },
    { location },
  );
  return {
    read,
    save,
    hydrate: () => {
      cleanup ??= effect?.();
    },
    detach: () => cleanup?.(),
    navigate: () => {
      location.href = 'https://fixture.invalid/feed';
    },
    render() {
      index = 0;
      const nodes = elements(
        actual.StandaloneAudienceForm({
          postId: post,
          ownerId: owner,
          binding,
          initial,
          initialRevision: revision,
        }),
      );
      const button = (label: string) =>
        nodes.find((node) => node.type === 'button' && node.props.children === label)?.props;
      const select = nodes.find((node) => node.type === 'select')?.props;
      return {
        button,
        select,
        edit: (value: StandaloneAudience) => select?.onChange?.({ target: { value } }),
        click: (label: string) => button(label)?.onClick?.(),
        status: nodes.find((node) => node.props.role === 'status')?.props.children,
        error: nodes.find((node) => node.props.role === 'alert')?.props.children,
        copy: nodes
          .map((n) => n.props.children)
          .filter((value): value is string => typeof value === 'string'),
        options: nodes.filter((n) => n.type === 'option').map((n) => n.props.value),
      };
    },
  };
}
it('SSR no interaction before mount, only exact five native options, same selection not a mutation', async () => {
  const f = fixture();
  let view = f.render();
  expect(view.select?.disabled).toBe(true);
  expect(view.options).toEqual(receipt.STANDALONE_AUDIENCES);
  expect(view.button(key('continue'))?.disabled).toBe(true);
  view.click(key('continue'));
  await settle();
  expect(f.save).not.toHaveBeenCalled();
  f.hydrate();
  view = f.render();
  expect(view.select?.disabled).toBe(false);
  expect(view.button(key('continue'))?.disabled).toBe(true);
});
it('explicit selected audience and confirm, Cancel dispatches nothing; one final click writes exact immutable expected+choice', async () => {
  const f = fixture();
  f.render();
  f.hydrate();
  f.render().edit('PRIVATE');
  f.render().click(key('continue'));
  let view = f.render();
  expect(view.copy).toContain(text('confirm', 'PRIVATE'));
  expect(f.save).not.toHaveBeenCalled();
  view.click(t('common.cancel'));
  expect(f.render().select?.value).toBe('PRIVATE');
  expect(f.save).not.toHaveBeenCalled();
  f.render().click(key('continue'));
  f.save.mockResolvedValue({ kind: 'saved', audience: 'PRIVATE' });
  view = f.render();
  view.click(key('save'));
  view.click(key('save'));
  await settle();
  expect(f.save).toHaveBeenCalledExactlyOnceWith(
    post,
    owner,
    binding,
    'FRIENDS',
    'PRIVATE',
    revision,
  );
  expect(f.render().status).toBe(text('saved', 'PRIVATE'));
  expect(f.render().select).toBeUndefined();
});
it.each(['FRIENDS', 'PRIVATE'] as const)(
  'confirmed actual effective %s truthfully shows unchanged or narrower, not requested Public',
  async (effective) => {
    const f = fixture();
    f.render();
    f.hydrate();
    f.render().edit('PUBLIC');
    f.render().click(key('continue'));
    f.save.mockResolvedValueOnce({ kind: 'saved', audience: effective });
    f.render().click(key('save'));
    await settle();
    const view = f.render();
    expect(view.status).toBe(text(effective === 'FRIENDS' ? 'unchanged' : 'narrower', effective));
    expect(view.copy).toContain(text('current', effective));
    expect(view.copy).not.toContain(text('current', 'PUBLIC'));
    expect(view.select).toBeUndefined();
  },
);
it('ambiguous commit shows last-known not current, freezes same attempt, explicit native read then separately review and choose', async () => {
  const f = fixture();
  f.render();
  f.hydrate();
  f.render().edit('PRIVATE');
  f.render().click(key('continue'));
  f.save.mockRejectedValueOnce(new Error('Lost result'));
  f.render().click(key('save'));
  await settle();
  let view = f.render();
  expect(view.error).toBe(key('unconfirmed'));
  expect(view.copy).toContain(text('lastKnown', 'FRIENDS'));
  expect(view.copy).not.toContain(text('current', 'FRIENDS'));
  expect(view.copy).toContain(text('requested', 'PRIVATE'));
  expect(view.button(key('save'))).toBeUndefined();
  expect(f.save).toHaveBeenCalledTimes(1);
  f.read.mockResolvedValueOnce({ kind: 'ready', audience: 'FOLLOWERS', revision });
  view.click(key('review'));
  await settle();
  view = f.render();
  expect(view.status).toBe(text('reviewed', 'FOLLOWERS'));
  expect(view.copy).toContain(text('requested', 'PRIVATE'));
  expect(view.button(key('save'))).toBeUndefined();
  expect(f.read).toHaveBeenCalledExactlyOnceWith(post, owner, binding);
  view.click(key('editAgain'));
  expect(f.render().select?.value).toBe('PRIVATE');
  expect(f.save).toHaveBeenCalledTimes(1);
  f.render().click(key('continue'));
  f.save.mockResolvedValueOnce({ kind: 'saved', audience: 'PRIVATE' });
  f.render().click(key('save'));
  await settle();
  expect(f.save.mock.calls[1]).toEqual([post, owner, binding, 'FOLLOWERS', 'PRIVATE', revision]);
});
it('matching explicit read never claims prior operation confirmed and same current selection cannot replay', async () => {
  const f = fixture();
  f.render();
  f.hydrate();
  f.render().edit('PRIVATE');
  f.render().click(key('continue'));
  f.save.mockResolvedValueOnce({ kind: 'review' });
  f.render().click(key('save'));
  await settle();
  f.read.mockResolvedValueOnce({ kind: 'ready', audience: 'PRIVATE', revision });
  f.render().click(key('review'));
  await settle();
  expect(f.render().status).toBe(text('reviewed', 'PRIVATE'));
  expect(f.render().status).not.toBe(text('saved', 'PRIVATE'));
  f.render().click(key('editAgain'));
  expect(f.render().button(key('continue'))?.disabled).toBe(true);
  expect(f.save).toHaveBeenCalledTimes(1);
});
it('owner retirement hides old selected/current audience and no action', async () => {
  const f = fixture();
  f.render();
  f.hydrate();
  f.render().edit('PRIVATE');
  f.render().click(key('continue'));
  f.save.mockResolvedValueOnce({ kind: 'retired' });
  f.render().click(key('save'));
  await settle();
  const view = f.render();
  expect(view.copy).not.toContain(text('current', 'FRIENDS'));
  expect(view.copy).not.toContain(text('requested', 'PRIVATE'));
  expect(view.select).toBeUndefined();
  expect(view.button(key('save'))).toBeUndefined();
  expect(f.save).toHaveBeenCalledTimes(1);
});

it('initial content changed retires selected action to explicit fresh document without dispatching another save', async () => {
  const f = fixture();
  f.render();
  f.hydrate();
  f.render().edit('PRIVATE');
  f.render().click(key('continue'));
  f.save.mockResolvedValueOnce({ kind: 'contentChanged' });
  f.render().click(key('save'));
  await settle();
  const view = f.render();
  expect(view.error).toBe(t('post.standaloneAudience.contentChanged'));
  expect(view.select).toBeUndefined();
  expect(view.button(key('save'))).toBeUndefined();
  expect(f.save).toHaveBeenCalledTimes(1);
});
it('ambiguous request followed by changed reviewed content requires fresh view, never claims previous write absent', async () => {
  const f = fixture();
  f.render();
  f.hydrate();
  f.render().edit('PRIVATE');
  f.render().click(key('continue'));
  f.save.mockResolvedValueOnce({ kind: 'review' });
  f.render().click(key('save'));
  await settle();
  f.read.mockResolvedValueOnce({ kind: 'ready', audience: 'FOLLOWERS', revision: changedRevision });
  f.render().click(key('review'));
  await settle();
  const view = f.render();
  expect(view.error).toBe(t('post.standaloneAudience.reviewedContentChanged'));
  expect(view.status).toBe(text('reviewed', 'FOLLOWERS'));
  expect(view.select).toBeUndefined();
  expect(view.button(key('save'))).toBeUndefined();
  expect(f.save).toHaveBeenCalledTimes(1);
});
