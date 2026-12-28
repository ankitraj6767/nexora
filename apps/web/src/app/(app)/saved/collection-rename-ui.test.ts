import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import { canonicalCollectionDraft } from '@/lib/saved-collection-name';
import type { RenameCollectionReceipt } from './collection-rename-action';
const viewerId = '11111111-1111-4111-8111-111111111111',
  other = '22222222-2222-4222-8222-222222222222',
  from = 'Fixture source',
  to = 'Fixture target';
const source = ts.transpileModule(
  readFileSync(new URL('./SavedCollectionRenameScope.tsx', import.meta.url), 'utf8'),
  {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
type Props = {
  children?: ReactNode;
  onClick?: () => void;
  onChange?: (event: { target: { value: string } }) => void;
  disabled?: boolean;
};
function find(
  node: ReactNode,
  predicate: (element: ReactElement<Props>) => boolean,
): ReactElement<Props> | undefined {
  if (!isValidElement<Props>(node)) return;
  if (predicate(node)) return node;
  for (const child of Array.isArray(node.props.children)
    ? (node.props.children as ReactNode[])
    : [node.props.children]) {
    const match = find(child, predicate);
    if (match) return match;
  }
}
function fixture() {
  let active = viewerId,
    cursor = 0;
  const slots: unknown[] = [],
    effects: (() => void)[] = [];
  type Effect = { deps: unknown[]; cleanup?: () => void };
  const action = vi.fn<typeof import('./collection-rename-action').renameOwnCollection>();
  const dependencies: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    react: {
      useRef(initial: unknown) {
        const i = cursor++;
        if (!(i in slots)) slots[i] = { current: initial };
        return slots[i];
      },
      useState(initial: unknown) {
        const i = cursor++;
        if (!(i in slots)) slots[i] = initial;
        return [
          slots[i],
          (next: unknown) => {
            slots[i] = next;
          },
        ];
      },
      useEffect(run: () => void | (() => void), deps: unknown[]) {
        const i = cursor++,
          prior = slots[i] as Effect | undefined;
        if (prior && deps.every((v, j) => Object.is(v, prior.deps[j]))) return;
        effects.push(() => {
          prior?.cleanup?.();
          const cleanup = run();
          slots[i] = { deps, cleanup: typeof cleanup === 'function' ? cleanup : undefined };
        });
      },
    },
    '@/app/_post/reactions': { useReactionViewer: () => active },
    '@/i18n/client': {
      useT: () => (key: string, vals?: Record<string, unknown>) =>
        vals ? key + ' ' + JSON.stringify(vals) : key,
    },
    '@/lib/saved-collection-name': { canonicalCollectionDraft },
    '../../_ui/Dialog': {
      Dialog: ({ open, children }: { open: boolean; children: ReactNode }) =>
        open ? jsx('section', { children }) : null,
    },
    './collection-rename-action': { renameOwnCollection: action },
  };
  const mod = {} as typeof import('./SavedCollectionRenameScope');
  (
    compileFunction(source, ['exports', 'require']) as (
      out: typeof mod,
      req: (name: string) => unknown,
    ) => void
  )(mod, (name) => {
    if (!(name in dependencies)) throw Error('Unexpected rename dependency');
    return dependencies[name];
  });
  function render() {
    cursor = 0;
    const tree = mod.SavedCollectionRenameScope({
      viewerId,
      from,
      names: [from, to],
      children: jsx('article', { children: 'Original private list' }),
    });
    effects.splice(0).forEach((run) => run());
    return tree;
  }
  return {
    action,
    render,
    html: () => renderToStaticMarkup(render()),
    button: (label: string) =>
      find(render(), (el) => el.type === 'button' && el.props.children === label)?.props,
    input: () => find(render(), (el) => el.type === 'input')?.props,
    actor: (id: string) => {
      active = id;
    },
  };
}
async function settle() {
  for (let i = 0; i < 8; i++) await Promise.resolve();
}
it('explicit merge immutable one attempt, old list retired, unknown review never retries', async () => {
  const f = fixture();
  expect(
    find(f.render(), (el) => el.type === 'button' && el.props.children === 'saved.rename.open')
      ?.props.disabled,
  ).toBe(true);
  f.button('saved.rename.open')?.onClick?.();
  f.input()?.onChange?.({ target: { value: to } });
  f.button('saved.rename.continue')?.onClick?.();
  expect(f.html()).toContain('saved.rename.mergeDetail');
  expect(f.action).not.toHaveBeenCalled();
  let resolve: (value: RenameCollectionReceipt) => void = () => {};
  f.action.mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    }),
  );
  const confirm = f.button('saved.rename.mergeConfirm');
  confirm?.onClick?.();
  confirm?.onClick?.();
  expect(f.action).toHaveBeenCalledExactlyOnceWith({ viewerId, from, to, mergeConfirmed: true });
  expect(f.html()).not.toContain('Original private list');
  resolve({ kind: 'review' });
  await settle();
  expect(f.html()).toContain('saved.rename.unconfirmed');
  expect(f.html()).toContain(to);
  expect(f.html()).toContain('target="_blank"');
  confirm?.onClick?.();
  expect(f.action).toHaveBeenCalledTimes(1);
});
it('exact new destination confirmed only after explicit review', async () => {
  const f = fixture();
  void f.render();
  f.button('saved.rename.open')?.onClick?.();
  f.input()?.onChange?.({ target: { value: '  New name  ' } });
  f.button('saved.rename.continue')?.onClick?.();
  expect(f.html()).toContain('saved.rename.confirmDetail');
  f.action.mockResolvedValueOnce({ kind: 'confirmed', to: 'New name', moved: 2 });
  f.button('saved.rename.confirm')?.onClick?.();
  await settle();
  expect(f.action).toHaveBeenCalledExactlyOnceWith({
    viewerId,
    from,
    to: 'New name',
    mergeConfirmed: false,
  });
  expect(f.html()).toContain('href="/saved?collection=New+name"');
  expect(f.html()).not.toContain('Original private list');
});
it('cancel and stale owner no mutation or old list', () => {
  const f = fixture();
  void f.render();
  f.button('saved.rename.open')?.onClick?.();
  f.input()?.onChange?.({ target: { value: to } });
  f.button('common.cancel')?.onClick?.();
  expect(f.action).not.toHaveBeenCalled();
  expect(f.html()).toContain('Original private list');
  f.button('saved.rename.open')?.onClick?.();
  f.input()?.onChange?.({ target: { value: to } });
  f.button('saved.rename.continue')?.onClick?.();
  const confirm = f.button('saved.rename.mergeConfirm');
  f.actor(other);
  expect(f.html()).not.toContain(to);
  expect(f.html()).not.toContain('Original private list');
  confirm?.onClick?.();
  f.actor(viewerId);
  expect(f.html()).toContain('saved.statusUnavailable');
  expect(f.action).not.toHaveBeenCalled();
});
