import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import ts from 'typescript';
import { test } from 'vitest';

type Row = { communityId: string; slug: string; postId: string; authorName: string };
type Result = { ok: boolean; error?: string };
type Element = {
  type: unknown;
  props: { children?: unknown; onClick?: () => void; disabled?: boolean };
};
const row: Row = {
  communityId: 'synthetic-community',
  slug: 'synthetic',
  postId: 'synthetic-post',
  authorName: 'Synthetic author',
};
const { outputText } = ts.transpileModule(
  readFileSync(new URL('./PostApprovalActions.tsx', import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } },
);

function fixture() {
  const hooks: unknown[] = [];
  const effects: (() => void)[] = [];
  const calls: [string, ...string[]][] = [];
  let slot = 0;
  let reloads = 0;
  let refreshes = 0;
  let mounted = true;
  let completion: Promise<void> | undefined;
  let settle: (result: Result) => void = () => assert.fail('no pending action');
  const location = {
    href: 'https://nexora.example/c/synthetic/moderation?logAfter=synthetic',
    reload: () => {
      reloads++;
    },
  };
  const create = (type: unknown, props: Element['props']) => ({ type, props });
  const action =
    (kind: string) =>
    (...args: string[]) => {
      calls.push([kind, ...args]);
      return new Promise<Result>((resolve) => {
        settle = resolve;
      });
    };
  const dependencies: Record<string, unknown> = {
    'react/jsx-runtime': { jsx: create, jsxs: create, Fragment: Symbol() },
    'next/navigation': {
      useRouter: () => ({
        refresh: () => {
          refreshes++;
        },
      }),
    },
    '@/i18n/client': { useT: () => (key: string) => key },
    '../../../communities/community-actions': {
      rejectCommunityPost: action('reject'),
      approveCommunityPost: action('approve'),
    },
    react: {
      useState: (initial: unknown) => {
        const index = slot++;
        if (!(index in hooks)) hooks[index] = initial;
        return [
          hooks[index],
          (value: unknown) => {
            hooks[index] = value;
          },
        ];
      },
      useRef: (initial: unknown) => {
        const index = slot++;
        if (!(index in hooks)) hooks[index] = { current: initial };
        return hooks[index];
      },
      useEffect: (effect: () => void) => effects.push(effect),
      useTransition: () => [
        false,
        (task: () => Promise<void>) => {
          completion = task();
        },
      ],
    },
  };
  type Exports = { PostApprovalActions?: (props: Row) => Element | null };
  const exports: Exports = {};
  const initialize = compileFunction(outputText, ['require', 'exports', 'window']) as (
    require: (key: string) => unknown,
    target: Exports,
    window: { location: typeof location },
  ) => void;
  initialize(
    (key) => {
      assert.ok(key in dependencies);
      return dependencies[key];
    },
    exports,
    { location },
  );
  const component = exports.PostApprovalActions;
  assert.ok(component);
  function render(props: Row) {
    slot = 0;
    effects.length = 0;
    return component?.(props);
  }
  function nodes(node: unknown): Element[] {
    if (Array.isArray(node)) return node.flatMap(nodes);
    if (!node || typeof node !== 'object' || !('type' in node) || !('props' in node)) return [];
    const element = node as Element;
    return [element, ...nodes(element.props.children)];
  }
  function choose(label: string) {
    const button = nodes(render(row)).find(
      (elem) => elem.type === 'button' && elem.props.children === label,
    )?.props;
    assert.ok(button?.onClick && !button.disabled);
    button.onClick();
  }
  function commit(props: Row = row) {
    if (!mounted) return null;
    const markup = render(props);
    for (const effect of effects) {
      effect();
      effect();
    }
    return markup;
  }
  return {
    calls,
    location,
    choose,
    commit,
    reject: () => {
      choose('communityModeration.posts.reject');
      choose('communityModeration.posts.reject');
    },
    finish: async (result: Result) => {
      settle(result);
      await completion;
    },
    detach: () => {
      mounted = false;
      effects.length = 0;
    },
    counts: () => ({ reloads, refreshes }),
  };
}

test('a successful exact rejection reconciles one still-mounted queue document once', async () => {
  const f = fixture();
  f.reject();
  assert.ok(f.commit());
  assert.deepEqual(f.counts(), { reloads: 0, refreshes: 0 });
  assert.deepEqual(f.calls, [['reject', row.communityId, row.slug, row.postId]]);

  await f.finish({ ok: true });
  assert.equal(f.commit(), null);
  assert.equal(f.commit({ ...row }), null);
  assert.deepEqual(f.counts(), { reloads: 1, refreshes: 0 });
  assert.equal(f.calls.length, 1);
});

test('cancelled confirmation and refused rejection preserve the queue controls and never reload', async () => {
  const f = fixture();
  f.choose('communityModeration.posts.reject');
  f.choose('common.cancel');
  assert.equal(f.calls.length, 0);
  f.reject();
  await f.finish({ ok: false, error: 'Synthetic refused rejection' });
  assert.match(JSON.stringify(f.commit()), /Synthetic refused rejection/);
  assert.deepEqual(f.counts(), { reloads: 0, refreshes: 0 });
  assert.equal(f.calls.length, 1);
});

test('approval still refreshes the router, not the document', async () => {
  const f = fixture();
  f.choose('communityModeration.approve');
  await f.finish({ ok: true });
  assert.ok(f.commit());
  assert.deepEqual(f.calls, [['approve', row.communityId, row.slug, row.postId]]);
  assert.deepEqual(f.counts(), { reloads: 0, refreshes: 1 });
});

test('confirmed rejection does not reload another page, query, or fragment', async () => {
  for (const url of [
    'https://nexora.example/c/another/moderation',
    'https://nexora.example/c/synthetic/moderation?logAfter=different',
    'https://nexora.example/c/synthetic/moderation?logAfter=synthetic#member-log',
  ]) {
    const f = fixture();
    f.reject();
    f.location.href = url;
    await f.finish({ ok: true });
    f.commit();
    assert.equal(f.counts().reloads, 0);
    assert.equal(f.calls.length, 1);
  }
});

test('a removed row or different post/community does not trigger recovery', async () => {
  const gone = fixture();
  gone.reject();
  gone.detach();
  await gone.finish({ ok: true });
  assert.equal(gone.commit(), null);
  assert.equal(gone.counts().reloads, 0);

  for (const props of [
    { ...row, postId: 'different-post' },
    { ...row, communityId: 'different-community' },
  ]) {
    const f = fixture();
    f.reject();
    await f.finish({ ok: true });
    assert.ok(f.commit(props));
    assert.equal(f.counts().reloads, 0);
    assert.equal(f.calls.length, 1);
  }
});
