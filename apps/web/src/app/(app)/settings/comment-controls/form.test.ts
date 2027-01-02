import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import en from '@/i18n/messages/en.json';
import { createTranslator } from '@/i18n/translate';
import * as receipt from './receipt';
import type { Controls } from './receipt';
import type { ReadResult, SaveResult } from './actions';
type Component = typeof import('./CommentControlsForm').CommentControlsForm;
type Props = {
  children?: ReactNode;
  name?: string;
  value?: string;
  disabled?: boolean;
  type?: string;
  role?: string;
  'aria-label'?: string;
  onChange?: (event: { target: { value: string } }) => void;
  onClick?: () => void;
  onSubmit?: (event: { preventDefault: () => void }) => void;
};
const initial: Controls = {
  whoCanComment: 'EVERYONE',
  holdForReviewFrom: 'EVERYONE',
  blockedKeywords: ['one\nphrase', '\u00a0literal\u00a0'],
};
const user = '11111111-1111-4111-8111-111111111111',
  binding = 'fixture-scope';
const t = createTranslator('en', en);
const source = ts.transpileModule(
  readFileSync(new URL('./CommentControlsForm.tsx', import.meta.url), 'utf8'),
  {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
const load = compileFunction(source, ['exports', 'require', 'window']) as (
  exports: { CommentControlsForm: Component },
  find: (name: string) => unknown,
  window: unknown,
) => void;
function elements(node: ReactNode): ReactElement<Props>[] {
  if (!isValidElement<Props>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(elements)];
}
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
function fixture() {
  const slots: unknown[] = [];
  let index = 0;
  let effect: (() => () => void) | undefined, cleanup: (() => void) | undefined;
  const save =
    vi.fn<
      (
        _user: string,
        _binding: string,
        _baseline: Controls,
        _draft: Controls,
      ) => Promise<SaveResult>
    >();
  const read = vi.fn<(_user: string, _binding: string) => Promise<ReadResult>>();
  const window = { location: { href: 'https://fixture.invalid/settings/comment-controls' } };
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    '@/i18n/client': { useT: () => t },
    './actions': { saveCommentControls: save, readCommentControls: read },
    './receipt': receipt,
    react: {
      useState: (initial: unknown) => {
        const at = index++;
        if (!(at in slots)) slots[at] = initial;
        return [
          slots[at],
          (value: unknown) => {
            slots[at] =
              typeof value === 'function'
                ? (value as (prior: unknown) => unknown)(slots[at])
                : value;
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
  const actual = {} as { CommentControlsForm: Component };
  load(
    actual,
    (name) => {
      if (!(name in deps)) throw Error('Unexpected fixture dependency ' + name);
      return deps[name];
    },
    window,
  );
  return {
    save,
    read,
    hydrate: () => {
      cleanup ??= effect?.();
    },
    detach: () => cleanup?.(),
    navigate: () => {
      window.location.href = 'https://fixture.invalid/elsewhere';
    },
    render() {
      index = 0;
      const nodes = elements(actual.CommentControlsForm({ initial, userId: user, binding }));
      const control = (name: string) => nodes.find((node) => node.props.name === name)?.props;
      const button = (label: string) =>
        nodes.find((node) => node.type === 'button' && node.props.children === label)?.props;
      const submit = nodes.find((node) => node.type === 'form')?.props.onSubmit;
      return {
        value: (name: string) => control(name)?.value,
        disabled: (name: string) => control(name)?.disabled,
        edit: (name: string, value: string) => control(name)?.onChange?.({ target: { value } }),
        submit: () => submit?.({ preventDefault: () => {} }),
        click: (label: string) => button(label)?.onClick?.(),
        button,
        remove: (label: string) =>
          nodes.find((node) => node.props['aria-label'] === label)?.props.onClick?.(),
        status: nodes.find((n) => n.props.role === 'status')?.props.children,
        error: nodes.find((n) => n.props.role === 'alert')?.props.children,
        options: nodes.filter((n) => n.type === 'option').map((n) => n.props.value),
        hasForm: !!submit,
      };
    },
  };
}
const key = (
  suffix:
    | 'save'
    | 'reviewCurrent'
    | 'keepDraft'
    | 'useCurrent'
    | 'addPhrase'
    | 'currentMatches'
    | 'currentDiffers'
    | 'unconfirmed',
) => t(`settings.commentControlsPage.${suffix}`);
it('SSR controlled fields cannot write before mounted owner; existing multiline phrase intact and no-change save disabled', async () => {
  const f = fixture();
  let view = f.render();
  expect(view.disabled('whoCanComment')).toBe(true);
  expect(view.value('keyword-0')).toBe('one\nphrase');
  expect(view.button(key('save'))?.disabled).toBe(true);
  view.submit();
  await settle();
  expect(f.save).not.toHaveBeenCalled();
  f.hydrate();
  view = f.render();
  expect(view.disabled('whoCanComment')).toBe(false);
  expect(view.button(key('save'))?.disabled).toBe(true);
  expect(view.options).toContain('EVERYONE');
});
it('one explicit changed audience dispatch, same phrase rows and actual current unrelated values acknowledged', async () => {
  const f = fixture();
  f.render();
  f.hydrate();
  f.render().edit('whoCanComment', 'FRIENDS');
  const saved: Controls = {
    ...initial,
    whoCanComment: 'FRIENDS',
    holdForReviewFrom: 'CLOSE_FRIENDS',
    blockedKeywords: ['native new phrase'],
  };
  f.save.mockResolvedValue({ kind: 'saved', value: saved });
  const view = f.render();
  view.submit();
  view.submit();
  await settle();
  expect(f.save).toHaveBeenCalledExactlyOnceWith(user, binding, initial, {
    ...initial,
    whoCanComment: 'FRIENDS',
  });
  expect(f.render().status).toBe(t('common.saved'));
  expect(f.render().value('holdForReviewFrom')).toBe('CLOSE_FRIENDS');
});
it('unknown operation locks inputs and preserves exact typed phrase; explicit review differs, keep only changed draft, separate save', async () => {
  const f = fixture();
  f.render();
  f.hydrate();
  f.render().edit('keyword-0', 'My\nDraft');
  f.save.mockResolvedValueOnce({ kind: 'review' });
  f.render().submit();
  await settle();
  let view = f.render();
  expect(view.value('keyword-0')).toBe('My\nDraft');
  expect(view.disabled('keyword-0')).toBe(true);
  expect(view.button(key('save'))).toBeUndefined();
  view.submit();
  await settle();
  expect(f.save).toHaveBeenCalledTimes(1);
  const fresh: Controls = {
    ...initial,
    holdForReviewFrom: 'CLOSE_FRIENDS',
    blockedKeywords: ['other current phrase'],
  };
  f.read.mockResolvedValue({ kind: 'ready', value: fresh });
  view.click(key('reviewCurrent'));
  await settle();
  view = f.render();
  expect(view.error).toBe(key('currentDiffers'));
  expect(view.value('keyword-0')).toBe('My\nDraft');
  expect(view.button(key('save'))).toBeUndefined();
  expect(f.read).toHaveBeenCalledExactlyOnceWith(user, binding);
  expect(f.save).toHaveBeenCalledTimes(1);
  view.click(key('keepDraft'));
  view = f.render();
  expect(view.value('holdForReviewFrom')).toBe('CLOSE_FRIENDS');
  expect(view.value('keyword-0')).toBe('My\nDraft');
  expect(view.button(key('save'))?.disabled).toBe(false);
  expect(f.save).toHaveBeenCalledTimes(1);
  const desired: Controls = { ...fresh, blockedKeywords: ['my\ndraft', '\u00a0literal\u00a0'] };
  f.save.mockResolvedValueOnce({ kind: 'saved', value: desired });
  view.submit();
  await settle();
  expect(f.save.mock.calls[1]).toEqual([user, binding, fresh, desired]);
});
it('read-only review matching desired field is truthful current match, not a saved receipt', async () => {
  const f = fixture();
  f.render();
  f.hydrate();
  f.render().edit('whoCanComment', 'FRIENDS');
  f.save.mockRejectedValueOnce(new Error('Lost action'));
  f.render().submit();
  await settle();
  f.read.mockResolvedValueOnce({ kind: 'ready', value: { ...initial, whoCanComment: 'FRIENDS' } });
  f.render().click(key('reviewCurrent'));
  await settle();
  expect(f.render().status).toBe(key('currentMatches'));
  expect(f.render().status).not.toBe(t('common.saved'));
  expect(f.save).toHaveBeenCalledTimes(1);
  expect(f.render().button(key('save'))?.disabled).toBe(true);
});
it('fresh owner retired removes all stale private form fields and prevents later write', async () => {
  const f = fixture();
  f.render();
  f.hydrate();
  f.render().edit('keyword-0', 'Private draft');
  f.save.mockResolvedValueOnce({ kind: 'retired' });
  f.render().submit();
  await settle();
  expect(f.render().hasForm).toBe(false);
  expect(f.render().value('keyword-0')).toBeUndefined();
  f.render().submit();
  await settle();
  expect(f.save).toHaveBeenCalledTimes(1);
});
it('stable phrase row removal and addition preserve untouched phrase identity and contents', () => {
  const f = fixture();
  f.render();
  f.hydrate();
  f.render().remove(t('settings.commentControlsPage.removePhrase', { count: 1 }));
  expect(f.render().value('keyword-0')).toBeUndefined();
  expect(f.render().value('keyword-1')).toBe('\u00a0literal\u00a0');
  f.render().click(key('addPhrase'));
  expect(f.render().value('keyword-2')).toBe('');
  expect(f.render().value('keyword-1')).toBe('\u00a0literal\u00a0');
});
