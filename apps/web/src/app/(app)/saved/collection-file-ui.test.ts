import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import { canonicalCollectionDraft } from '@/lib/saved-collection-name';
import type { FilingReceipt } from './collection-file-action';
import type { SavedRowRemovalControl } from './UnsaveButton';
const viewerId = '11111111-1111-4111-8111-111111111111',
  other = '22222222-2222-4222-8222-222222222222',
  postId = '33333333-3333-4333-8333-333333333333',
  from = 'Fixture source',
  to = 'Fixture target';
const source = ts.transpileModule(
  readFileSync(new URL('./SavedPostFilingScope.tsx', import.meta.url), 'utf8'),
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
  control?: SavedRowRemovalControl;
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
function fixture(collection?: string) {
  let active = viewerId,
    cursor = 0;
  const slots: unknown[] = [],
    effects: (() => void)[] = [];
  type Effect = { deps: unknown[]; cleanup?: () => void };
  const action = vi.fn<typeof import('./collection-file-action').fileOwnSavedPost>();
  const Removal = ({ control }: { control: SavedRowRemovalControl }) =>
    jsx('button', { disabled: control.disabled, children: 'Synthetic remove control' });
  const dependencies: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    react: {
      useId() {
        const i = cursor++;
        return `synthetic-filing-${i}`;
      },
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
    './collection-file-action': { fileOwnSavedPost: action },
    './UnsaveButton': { UnsaveButton: Removal },
  };
  const mod = {} as typeof import('./SavedPostFilingScope');
  (
    compileFunction(source, ['exports', 'require']) as (
      out: typeof mod,
      req: (name: string) => unknown,
    ) => void
  )(mod, (name) => {
    if (!(name in dependencies)) throw Error('Unexpected filing dependency');
    return dependencies[name];
  });
  function render() {
    cursor = 0;
    const tree = mod.SavedPostFilingScope({
      viewerId,
      postId,
      names: [from, to],
      collection,
      children: jsx('article', { children: 'Original private list' }),
    });
    effects.splice(0).forEach((run) => run());
    return tree;
  }
  return {
    action,
    removal: () => find(render(), (el) => el.type === Removal)?.props.control,
    render,
    html: () => renderToStaticMarkup(render()),
    button: (label: string) =>
      find(render(), (el) => el.type === 'button' && el.props.children === label)?.props,
    input: () => find(render(), (el) => el.type === 'input')?.props,
    select: (value: string) =>
      find(render(), (el) => el.type === 'select')?.props.onChange?.({ target: { value } }),
    actor: (id: string) => {
      active = id;
    },
  };
}
async function settle() {
  for (let i = 0; i < 8; i++) await Promise.resolve();
}

it('explicit default, one immutable attempt, unknown retains request and retires selected private row', async () => {
  const f = fixture();
  expect(
    find(f.render(), (el) => el.type === 'button' && el.props.children === 'saved.filing.open')
      ?.props.disabled,
  ).toBe(true);
  f.button('saved.filing.open')?.onClick?.();
  f.select('default');
  f.button('saved.filing.review')?.onClick?.();
  expect(f.html()).toContain('saved.filing.confirmDefault');
  expect(f.html()).toContain('saved.filing.raceCopy');
  expect(f.action).not.toHaveBeenCalled();
  let resolve: (value: FilingReceipt) => void = () => {};
  f.action.mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    }),
  );
  const confirm = f.button('saved.filing.confirm');
  confirm?.onClick?.();
  confirm?.onClick?.();
  expect(f.action).toHaveBeenCalledExactlyOnceWith({
    viewerId,
    postId,
    destination: { mode: 'default' },
  });
  expect(f.html()).not.toContain('Original private list');
  resolve({ kind: 'review' });
  await settle();
  expect(f.html()).toContain('saved.filing.unconfirmed');
  expect(f.html()).toContain('saved.unsorted');
  expect(f.html()).toContain('target="_blank"');
  confirm?.onClick?.();
  expect(f.action).toHaveBeenCalledTimes(1);
});
it('explicit new destination canonicalized and current exact receipt alone provides destination review', async () => {
  const f = fixture();
  void f.render();
  f.button('saved.filing.open')?.onClick?.();
  f.select('new');
  f.input()?.onChange?.({ target: { value: '  New name  ' } });
  f.button('saved.filing.review')?.onClick?.();
  expect(f.html()).toContain('saved.filing.confirmDetail');
  f.action.mockResolvedValueOnce({ kind: 'confirmed', collection: 'New name', created: true });
  f.button('saved.filing.confirm')?.onClick?.();
  await settle();
  expect(f.action).toHaveBeenCalledExactlyOnceWith({
    viewerId,
    postId,
    destination: { mode: 'new', name: 'New name' },
  });
  expect(f.html()).toContain('href="/saved?collection=New+name"');
  expect(f.html()).not.toContain('Original private list');
});
it('cancel and stale current owner no mutation or private previous row', () => {
  const f = fixture();
  void f.render();
  f.button('saved.filing.open')?.onClick?.();
  f.select('default');
  f.button('common.cancel')?.onClick?.();
  expect(f.action).not.toHaveBeenCalled();
  expect(f.html()).toContain('Original private list');
  f.button('saved.filing.open')?.onClick?.();
  f.select('default');
  f.button('saved.filing.review')?.onClick?.();
  const confirm = f.button('saved.filing.confirm');
  f.actor(other);
  expect(f.html()).not.toContain('Original private list');
  confirm?.onClick?.();
  f.actor(viewerId);
  expect(f.html()).toContain('saved.statusUnavailable');
  expect(f.action).not.toHaveBeenCalled();
});

it('confirmed selected removal retires card and filing together, preserves the exact named filter review', () => {
  const f = fixture(from);
  void f.render();
  const filing = f.button('saved.filing.open');
  const removal = f.removal();
  expect(removal?.disabled).toBe(false);
  expect(removal?.begin()).toBe(true);
  expect(removal?.begin()).toBe(false);
  filing?.onClick?.();
  expect(f.html()).toContain('Original private list');
  expect(f.button('saved.filing.open')?.disabled).toBe(true);
  expect(f.removal()?.disabled).toBe(true);
  expect(f.action).not.toHaveBeenCalled();
  removal?.settle('confirmed');
  expect(f.html()).toContain('saved.removed');
  expect(f.html()).toContain('href="/saved?collection=Fixture+source"');
  expect(f.html()).not.toContain('Original private list');
  expect(f.button('saved.filing.open')).toBeUndefined();
  expect(f.removal()).toBeUndefined();
  removal?.settle('review');
  expect(f.html()).toContain('saved.removed');
});
it('unknown selected removal retains row but retires both controls, preserving explicit default filter', () => {
  const f = fixture('');
  void f.render();
  const removal = f.removal();
  const staleFiling = f.button('saved.filing.open');
  expect(removal?.begin()).toBe(true);
  removal?.settle('review');
  expect(f.html()).toContain('Original private list');
  expect(f.html()).toContain('saved.changeUnconfirmed');
  expect(f.html()).toContain('href="/saved?collection="');
  expect(f.html()).not.toContain('saved.removed');
  expect(f.button('saved.filing.open')).toBeUndefined();
  expect(f.removal()).toBeUndefined();
  staleFiling?.onClick?.();
  expect(removal?.begin()).toBe(false);
  expect(f.action).not.toHaveBeenCalled();
});
it('filing dialog and removal cannot overlap, even stale same-render events; cancel unlocks removal', () => {
  const f = fixture();
  void f.render();
  const removal = f.removal();
  f.button('saved.filing.open')?.onClick?.();
  expect(removal?.begin()).toBe(false);
  expect(f.removal()?.disabled).toBe(true);
  f.button('common.cancel')?.onClick?.();
  const next = f.removal();
  expect(next?.begin()).toBe(true);
  f.actor(other);
  expect(f.html()).not.toContain('Original private list');
  next?.settle('confirmed');
  f.actor(viewerId);
  expect(f.html()).toContain('saved.statusUnavailable');
  expect(f.html()).not.toContain('saved.removed');
});

it('both destination selects use distinct explicit labels with no option text inside the label', () => {
  const f = fixture();
  void f.render();
  f.button('saved.filing.open')?.onClick?.();
  f.select('existing');
  const html = f.html();
  const destination = /<label for="([^"]+)">saved\.filing\.destination<\/label>/.exec(html)?.[1];
  const existing = /<label for="([^"]+)">saved\.filing\.existingName<\/label>/.exec(html)?.[1];
  expect(destination).toBeTruthy();
  expect(existing).toBeTruthy();
  expect(destination).not.toBe(existing);
  expect(html).toContain(`<select id="${destination}"`);
  expect(html).toContain(`<select id="${existing}"`);
});
