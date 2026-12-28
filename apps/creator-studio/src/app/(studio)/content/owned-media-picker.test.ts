import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { beforeEach, expect, it, vi } from 'vitest';
import { isUuid } from './post-receipt';
import * as mediaHelpers from './owned-media';
import type { OwnedMediaChoice, OwnedMediaPage } from './owned-media';

type Component = typeof import('./OwnedMediaPicker').OwnedMediaPicker;
type Props = {
  children?: ReactNode;
  type?: string;
  role?: string;
  checked?: boolean;
  disabled?: boolean;
  onClick?: () => void;
  onChange?: () => void;
  'aria-label'?: string;
};

const OWNER = '00000000-0000-4000-8000-000000000001';
const OTHER = '00000000-0000-4000-8000-000000000002';
const loadPage =
  vi.fn<
    (
      owner: string,
      cursor: string | null,
    ) => Promise<{ page?: OwnedMediaPage; ownerId?: string; error?: string; retired?: true }>
  >();
const image: OwnedMediaChoice = {
  assetId: '00000000-0000-4000-8000-000000000010',
  kind: 'IMAGE',
  sourceCursor: null,
  altText: 'Synthetic image',
};
const video: OwnedMediaChoice = {
  assetId: '00000000-0000-4000-8000-000000000011',
  kind: 'VIDEO',
  sourceCursor: 'older-page',
  altText: 'Synthetic video',
};
const gif: OwnedMediaChoice = {
  assetId: '00000000-0000-4000-8000-000000000012',
  kind: 'GIF',
  sourceCursor: 'older-page',
  altText: 'Synthetic GIF',
};

const source = ts.transpileModule(
  readFileSync(new URL('./OwnedMediaPicker.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'OwnedMediaPicker.tsx',
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
const load = compileFunction(source, ['exports', 'require']) as (
  exports: { OwnedMediaPicker: Component },
  dependency: (name: string) => unknown,
) => void;

function elements(node: ReactNode): ReactElement<Props>[] {
  if (!isValidElement<Props>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(elements)];
}
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

function fixture(max = 2) {
  let at = 0;
  let selected: OwnedMediaChoice[] = [];
  let disabled = false;
  let owner: string | undefined = OWNER;
  const hooks: unknown[] = [];
  const effects: (() => void)[] = [];
  const dependencies: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': 'a',
    './actions': { loadOwnedPostMedia: loadPage },
    './owned-media': mediaHelpers,
    './post-receipt': { isUuid },
    react: {
      useState: (initial: unknown) => {
        const slot = at++;
        if (!(slot in hooks)) hooks[slot] = initial;
        return [
          hooks[slot],
          (value: unknown) => {
            hooks[slot] =
              typeof value === 'function'
                ? (value as (prev: unknown) => unknown)(hooks[slot])
                : value;
          },
        ];
      },
      useEffect: (effect: () => void | (() => void), deps: unknown[]) => {
        const slot = at++;
        const previous = hooks[slot] as { deps: unknown[]; cleanup?: () => void } | undefined;
        if (
          previous?.deps.length === deps.length &&
          deps.every((value, index) => Object.is(value, previous.deps[index]))
        )
          return;
        effects.push(() => {
          previous?.cleanup?.();
          hooks[slot] = { deps, cleanup: effect() };
        });
      },
      useRef: (initial: unknown) => {
        const slot = at++;
        if (!(slot in hooks)) hooks[slot] = { current: initial };
        return hooks[slot];
      },
    },
  };
  const compiled = {} as { OwnedMediaPicker: Component };
  load(compiled, (name) => {
    if (!(name in dependencies)) throw new Error(`Unexpected dependency: ${name}`);
    return dependencies[name];
  });

  function render() {
    at = 0;
    const nodes = elements(
      compiled.OwnedMediaPicker({
        selected,
        owner,
        max,
        disabled,
        onChange: (value) => {
          selected = value;
        },
      }),
    );
    effects.splice(0).forEach((effect) => effect());
    const checkboxes = nodes.filter(({ props }) => props.type === 'checkbox');
    return {
      selected,
      nodes,
      checkboxes,
      click: (label: string) => {
        const action = nodes.find(
          ({ type, props }) =>
            type === 'button' && (props.children === label || props['aria-label']?.includes(label)),
        )?.props.onClick;
        if (!action) throw new Error(`No button ${label}`);
        action();
      },
      choose: (index: number) => checkboxes[index]?.props.onChange?.(),
      error: nodes.find(({ props }) => props.role === 'alert')?.props.children,
    };
  }
  return {
    render,
    setOwner(next: string | undefined) {
      owner = next;
    },
    block() {
      disabled = true;
    },
  };
}

beforeEach(() => vi.resetAllMocks());

it('loads only read-only owner pages, selects ordered files across pages, enforces the cap and never deletes on remove', async () => {
  const picker = fixture();
  loadPage.mockResolvedValueOnce({
    ownerId: OWNER,
    page: { choices: [image], nextCursor: 'older-page' },
  });
  picker.render().click('Choose media from library');
  await settle();
  expect(loadPage).toHaveBeenCalledExactlyOnceWith(OWNER, null);
  picker.render().choose(0);
  expect(picker.render().selected).toEqual([image]);

  loadPage.mockResolvedValueOnce({
    ownerId: OWNER,
    page: { choices: [video, gif], nextCursor: null },
  });
  picker.render().click('Load older uploads');
  await settle();
  expect(loadPage).toHaveBeenNthCalledWith(2, OWNER, 'older-page');
  picker.render().choose(1);
  expect(picker.render().selected).toEqual([image, video]);
  expect(picker.render().checkboxes[2]?.props.disabled).toBe(true);
  // Simulate an event bypassing the disabled checkbox; the selection cap is enforced by the handler too.
  picker.render().choose(2);
  expect(picker.render().selected).toEqual([image, video]);

  picker.render().click('Remove Image');
  expect(picker.render().selected).toEqual([video]);
  picker.render().choose(2);
  expect(picker.render().selected).toEqual([video, gif]);
  expect(loadPage).toHaveBeenCalledTimes(2);
});

it('keeps the chosen asset when refreshing a media page fails', async () => {
  const picker = fixture();
  loadPage.mockResolvedValueOnce({ ownerId: OWNER, page: { choices: [image], nextCursor: null } });
  picker.render().click('Choose media from library');
  await settle();
  picker.render().choose(0);

  loadPage.mockRejectedValueOnce(new Error('Synthetic failed read'));
  picker.render().click('Refresh media choices');
  await settle();
  expect(picker.render().error).toContain('Your selections are still here');
  expect(picker.render().selected).toEqual([image]);
});

it('explicitly reorders attachments without reads, uploads or removals and rejects stale controls', async () => {
  const picker = fixture(3);
  loadPage.mockResolvedValueOnce({
    ownerId: OWNER,
    page: { choices: [image, video, gif], nextCursor: null },
  });
  picker.render().click('Choose media from library');
  await settle();
  picker.render().choose(0);
  picker.render().choose(1);
  picker.render().choose(2);
  const before = picker.render();
  expect(
    before.nodes.find((n) => n.props['aria-label'] === 'Move attachment 1 earlier')?.props.disabled,
  ).toBe(true);
  expect(
    before.nodes.find((n) => n.props['aria-label'] === 'Move attachment 3 later')?.props.disabled,
  ).toBe(true);
  before.click('Move attachment 1 earlier');
  expect(picker.render().selected).toEqual([image, video, gif]);
  before.click('Move attachment 3 earlier');
  expect(picker.render().selected).toEqual([image, gif, video]);
  before.click('Move attachment 2 earlier');
  expect(picker.render().selected).toEqual([image, gif, video]);
  picker.render().click('Move attachment 1 later');
  expect(picker.render().selected).toEqual([gif, image, video]);
  const current = picker.render();
  picker.block();
  picker.render();
  current.click('Move attachment 1 later');
  expect(picker.render().selected).toEqual([gif, image, video]);
  expect(loadPage).toHaveBeenCalledExactlyOnceWith(OWNER, null);
});

it('expired preview retires on timer without removing selected owner asset or reloading library', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  try {
    vi.setSystemTime(new Date('2026-12-25T12:00:00Z'));
    const picker = fixture();
    const choice = {
      ...image,
      thumbnail: 'https://storage.example.test/synthetic',
      thumbnailExpiresAt: '2026-12-25T12:00:01Z',
    };
    loadPage.mockResolvedValueOnce({
      ownerId: OWNER,
      page: { choices: [choice], nextCursor: null },
    });
    picker.render().click('Choose media from library');
    await settle();
    expect(picker.render().nodes.some((node) => node.type === 'img')).toBe(true);
    expect(vi.getTimerCount()).toBe(1);
    picker.render().choose(0);
    expect(picker.render().selected).toEqual([choice]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(vi.getTimerCount()).toBe(0);
    expect(picker.render().nodes.some((node) => node.type === 'img')).toBe(false);
    expect(picker.render().selected).toEqual([choice]);
    expect(loadPage).toHaveBeenCalledExactlyOnceWith(OWNER, null);
  } finally {
    vi.useRealTimers();
  }
});

it('retired owner and late page response cannot expose choices, replace newer page or mutate retained draft', async () => {
  const picker = fixture();
  loadPage.mockResolvedValueOnce({
    ownerId: OWNER,
    page: { choices: [image], nextCursor: 'older-page' },
  });
  picker.render().click('Choose media from library');
  await settle();
  picker.render().choose(0);
  const prior = picker.render();
  let complete!: (value: { ownerId: string; page: OwnedMediaPage }) => void;
  loadPage.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        complete = resolve;
      }),
  );
  prior.click('Load older uploads');
  picker.setOwner(OTHER);
  picker.render();
  expect(picker.render().checkboxes).toHaveLength(0);
  expect(picker.render().nodes.some((node) => node.props['aria-label'] === 'Selected media')).toBe(
    false,
  );
  prior.choose(0);
  expect(picker.render().selected).toEqual([image]);
  loadPage.mockResolvedValueOnce({ ownerId: OTHER, page: { choices: [gif], nextCursor: null } });
  picker.render().click('Choose media from library');
  await settle();
  expect(picker.render().checkboxes).toHaveLength(1);
  expect(picker.render().checkboxes[0]?.props.disabled).toBe(true);
  picker.render().choose(0);
  expect(picker.render().selected).toEqual([image]);
  complete({ ownerId: OWNER, page: { choices: [image, video], nextCursor: null } });
  await settle();
  expect(picker.render().checkboxes).toHaveLength(1);
  expect(picker.render().selected).toEqual([image]);
  expect(loadPage).toHaveBeenNthCalledWith(3, OTHER, null);
});
it('same owner identity unconfirmed retires library rows while preserving selected draft', async () => {
  const picker = fixture();
  loadPage.mockResolvedValueOnce({
    ownerId: OWNER,
    page: { choices: [image, video], nextCursor: null },
  });
  picker.render().click('Choose media from library');
  await settle();
  picker.render().choose(0);
  const prior = picker.render();
  loadPage.mockResolvedValueOnce({ retired: true, error: 'Identity changed' });
  prior.click('Refresh media choices');
  await settle();
  expect(picker.render().checkboxes).toHaveLength(0);
  prior.choose(1);
  expect(picker.render().selected).toEqual([image]);
  expect(picker.render().error).toBe('Identity changed');
});
