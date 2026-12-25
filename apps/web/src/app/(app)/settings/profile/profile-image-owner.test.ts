import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode, Fragment } from 'react';
import { jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import type { ProfileImageSlot } from './ProfileImages';
type Component = typeof ProfileImageSlot;
type Result = { ok: boolean; association?: { assetId: string | null; image: null }; code?: string };
type Props = {
  children?: ReactNode;
  role?: string;
  onClick?: () => void;
  disabled?: boolean;
  type?: string;
};
function elements(node: ReactNode): ReactElement<Props>[] {
  return isValidElement<Props>(node)
    ? [node, ...Children.toArray(node.props.children).flatMap(elements)]
    : [];
}
const output = ts.transpileModule(
  readFileSync(new URL('./ProfileImages.tsx', import.meta.url), 'utf8'),
  {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
const initialId = 'fixture-existing';
const newId = 'fixture-new';
function mount(uploaded: boolean) {
  const slots: unknown[] = [];
  let hook = 0;
  let pending: Promise<void> | undefined;
  const mutation = vi.fn<() => Promise<Result>>();
  const owner = vi.fn<() => Promise<{ ok: boolean }>>().mockResolvedValue({ ok: true });
  let items: unknown[] = uploaded
    ? [{ state: 'done', assetId: newId, preview: 'blob:fixture' }]
    : [];
  const clear = vi.fn(() => {
    items = [];
  });
  const deps: Record<string, unknown> = {
    react: {
      useState: (initial: unknown) => {
        const at = hook++;
        if (!(at in slots)) slots[at] = initial;
        return [
          slots[at],
          (next: unknown) => {
            slots[at] =
              typeof next === 'function' ? (next as (prior: unknown) => unknown)(slots[at]) : next;
          },
        ];
      },
      useRef: (initial: unknown) => {
        const at = hook++;
        if (!(at in slots)) slots[at] = { current: initial };
        return slots[at];
      },
      useMemo: (fn: () => unknown) => fn(),
      useEffect: (effect: () => unknown) => {
        effect();
      },
      useTransition: () => [
        Boolean(pending),
        (action: () => Promise<void>) => {
          pending = action().finally(() => {
            pending = undefined;
          });
        },
      ],
    },
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    '@/lib/upload-client': { ACCEPTED_IMAGE_TYPES: ['image/png'] },
    '../../Avatar': { Avatar: () => null },
    '../../useAttachments': {
      useAttachments: () => ({ items, clear, add: vi.fn(), remove: vi.fn(), retry: vi.fn() }),
    },
    '@/i18n/client': { useT: () => (key: string) => key },
    '../settings-actions': { updateProfileImage: mutation },
    '../security/step-up-actions': { verifyCurrentStepUpScope: owner },
  };
  const exports = {} as { ProfileImageSlot: Component };
  const load = compileFunction(output, ['exports', 'require']) as (
    exports: { ProfileImageSlot: Component },
    require: (id: string) => unknown,
  ) => void;
  load(exports, (key) => {
    if (!(key in deps)) throw Error('Unexpected dependency ' + key);
    return deps[key];
  });
  const render = () => {
    hook = 0;
    const all = elements(
      exports.ProfileImageSlot({
        slot: 'avatar',
        current: null,
        displayName: 'Synthetic',
        expectedMediaId: initialId,
        expectedUserId: 'owner',
        binding: 'binding',
      }),
    );
    return {
      remove: () =>
        all
          .find((row) => row.type === 'button' && row.props.children === 'common.remove')
          ?.props.onClick?.(),
      error: all.find((row) => row.props.role === 'alert')?.props.children,
      notice: (label: string) => all.some((row) => row.props.children === label),
      hasReview: () => all.some((row) => row.props.children === 'settings.profilePage.reviewPhoto'),
    };
  };
  return { render, mutation, owner, clear, finish: () => pending };
}
it('binds removal to the old own slot and suppresses duplicate dispatch before pending paints', async () => {
  const f = mount(false);
  let finish!: (result: Result) => void;
  f.mutation.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  const current = f.render();
  current.remove();
  current.remove();
  expect(f.mutation).toHaveBeenCalledExactlyOnceWith('avatar', null, 'owner', 'binding', initialId);
  finish({ ok: true, association: { assetId: null, image: null } });
  await f.finish();
  expect(f.owner).toHaveBeenCalledExactlyOnceWith('owner', 'binding');
  expect(f.render().notice('settings.profilePage.removed')).toBe(true);
  expect(f.render().hasReview()).toBe(true);
});
it('retires an upload association acknowledged after the owner changes and does not retry or delete it', async () => {
  const f = mount(true);
  f.mutation.mockResolvedValueOnce({ ok: true, association: { assetId: newId, image: null } });
  f.owner.mockResolvedValueOnce({ ok: false });
  f.render();
  await f.finish();
  expect(f.mutation).toHaveBeenCalledExactlyOnceWith(
    'avatar',
    newId,
    'owner',
    'binding',
    initialId,
  );
  expect(f.render().error).toBe('settings.profilePage.saveUnconfirmed');
  expect(f.render().notice('settings.profilePage.updated')).toBe(false);
  expect(f.render().hasReview()).toBe(true);
  expect(f.clear).toHaveBeenCalledOnce();
  expect(f.mutation).toHaveBeenCalledOnce();
});
