import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import ts from 'typescript';
import { test } from 'vitest';

type Event = { id: string; state: 'SCHEDULED' | 'CANCELLED' };
type Result = { ok: boolean; error?: string };
type Element = {
  type: unknown;
  props: {
    children?: unknown;
    onClick?: () => void;
    onChange?: (event: { target: { value: string } }) => void;
    disabled?: boolean;
    role?: string;
  };
};
const first = { id: 'synthetic-first', state: 'SCHEDULED' } satisfies Event;
const newer = { id: 'synthetic-second', state: 'SCHEDULED' } satisfies Event;

const { outputText } = ts.transpileModule(
  readFileSync(new URL('./HostControls.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'HostControls.tsx',
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  },
);

function fixture() {
  const slots: unknown[] = [];
  const effects: (() => void)[] = [];
  const actionCalls: [string, string][] = [];
  let slotIndex = 0;
  let reloads = 0;
  let mounted = true;
  let completion: Promise<void> | undefined;
  let settleResult: (result: Result) => void = () => assert.fail('no pending action');
  const loc = {
    href: 'https://nexora.example/e/synthetic-first',
    reload: () => {
      reloads++;
    },
  };
  const create = (type: unknown, props: Element['props']): Element => ({ type, props });
  const dependencies: Record<string, unknown> = {
    'next/link': () => null,
    'react/jsx-runtime': { jsx: create, jsxs: create, Fragment: Symbol() },
    react: {
      useState: (initial: unknown) => {
        const slot = slotIndex++;
        if (!(slot in slots)) slots[slot] = initial;
        return [
          slots[slot],
          (value: unknown) => {
            slots[slot] = value;
          },
        ];
      },
      useRef: (initial: unknown) => {
        const slot = slotIndex++;
        if (!(slot in slots)) slots[slot] = { current: initial };
        return slots[slot];
      },
      useEffect: (effect: () => void) => {
        effects.push(effect);
      },
      useTransition: () => [
        false,
        (action: () => Promise<void>) => {
          completion = action();
        },
      ],
    },
    '@/i18n/client': { useT: () => (key: string) => key },
    '@/app/(app)/events/event-actions': {
      cancelEvent: (id: string, reason: string) => {
        actionCalls.push([id, reason]);
        return new Promise<Result>((resolve) => {
          settleResult = resolve;
        });
      },
    },
  };
  type Component = (props: { event: Event }) => Element | null;
  const exports: { HostControls?: Component } = {};
  const runComponent = compileFunction(outputText, ['require', 'exports', 'window']) as (
    require: (key: string) => unknown,
    exports: { HostControls?: Component },
    window: { location: typeof loc },
  ) => void;
  runComponent(
    (key) => {
      if (!(key in dependencies)) assert.fail('unexpected test module');
      return dependencies[key];
    },
    exports,
    { location: loc },
  );
  const HostControls = exports.HostControls;
  assert.ok(HostControls);

  function render(event: Event) {
    slotIndex = 0;
    effects.length = 0;
    return HostControls?.({ event });
  }
  function nodes(node: unknown): Element[] {
    if (Array.isArray(node)) return node.flatMap(nodes);
    if (typeof node !== 'object' || !node || !('type' in node) || !('props' in node)) return [];
    const element = node as Element;
    return [element, ...nodes(element.props.children)];
  }
  function choose(event: Event, text: string) {
    const button = nodes(render(event)).find(
      (node) => node.type === 'button' && node.props.children === text,
    )?.props;
    assert.ok(button?.onClick && !button.disabled);
    button.onClick();
  }
  function begin() {
    choose(first, 'events.host.cancelThis');
    const change = nodes(render(first)).find((x) => x.type === 'textarea')?.props.onChange;
    assert.ok(change);
    change({ target: { value: 'Synthetic cancellation reason' } });
    choose(first, 'events.host.confirmCancel');
  }
  function commit(event: Event) {
    if (!mounted) return null;
    const markup = render(event);
    // Run again to model effect replay: the same receipt must still be consumed only once.
    for (const run of effects) {
      run();
      run();
    }
    return markup;
  }
  async function resolveAction(result: Result) {
    settleResult(result);
    await completion;
  }

  const unmount = () => {
    mounted = false;
    effects.length = 0;
  };
  return { loc, actionCalls, begin, commit, resolveAction, unmount, count: () => reloads };
}

test('reconciles the stale scheduled host view once, only after exact successful receipt', async () => {
  const f = fixture();
  f.begin();
  assert.equal(f.count(), 0);
  assert.ok(f.commit(first));
  assert.equal(f.count(), 0);

  await f.resolveAction({ ok: true });
  const settled = f.commit(first);
  assert.equal(f.count(), 1);
  assert.equal(settled, null);
  assert.equal(f.commit({ ...first }), null);
  assert.equal(f.count(), 1);
  assert.deepEqual(f.actionCalls, [[first.id, 'Synthetic cancellation reason']]);
});

test('does not reload or retire the form for an unconfirmed failure', async () => {
  const f = fixture();
  f.begin();
  await f.resolveAction({ ok: false, error: 'Synthetic refused cancellation' });
  assert.match(JSON.stringify(f.commit(first)), /Synthetic refused cancellation/);
  assert.equal(f.count(), 0);
});

test('does not replay the action or refresh if the canonical cancelled view already won', async () => {
  const f = fixture();
  f.begin();
  await f.resolveAction({ ok: true });
  assert.equal(f.commit({ ...first, state: 'CANCELLED' }), null);
  assert.equal(f.count(), 0);
  assert.equal(f.actionCalls.length, 1);
});

test('does not follow a successful old cancellation to a different URL or newer event', async () => {
  const changedRoute = fixture();
  changedRoute.begin();
  changedRoute.loc.href = 'https://nexora.example/e/unrelated-view';
  await changedRoute.resolveAction({ ok: true });
  changedRoute.commit(first);
  assert.equal(changedRoute.count(), 0);

  const changedEvent = fixture();
  changedEvent.begin();
  await changedEvent.resolveAction({ ok: true });
  assert.ok(changedEvent.commit(newer));
  assert.equal(changedEvent.count(), 0);
});

test('does not reload a changed fragment or schedule a recovery from a detached view', async () => {
  const changedFragment = fixture();
  changedFragment.begin();
  changedFragment.loc.href += '#different-section';
  await changedFragment.resolveAction({ ok: true });
  changedFragment.commit(first);
  assert.equal(changedFragment.count(), 0);

  const detached = fixture();
  detached.begin();
  detached.unmount();
  await detached.resolveAction({ ok: true });
  assert.equal(detached.commit(first), null);
  assert.equal(detached.count(), 0);
  assert.equal(detached.actionCalls.length, 1);
});
