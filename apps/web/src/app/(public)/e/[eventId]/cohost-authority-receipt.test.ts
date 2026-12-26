import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import type { CohostScope } from '@/app/(app)/events/event-actions';
type Component = typeof import('./CohostButton');
type Node = {
  type: unknown;
  props: {
    children?: unknown;
    value?: {
      ids: ReadonlySet<string>;
      confirm: (id: string, cohost: boolean) => void;
      retireAuthority: (confirmed: boolean) => void;
    };
    onClick?: () => void;
    disabled?: boolean;
    role?: string;
  };
};
const code = ts.transpileModule(
  readFileSync(new URL('./CohostButton.tsx', import.meta.url), 'utf8'),
  {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
const host = 'fixture-host',
  actor = 'fixture-cohost',
  eventId = 'fixture-event',
  target = 'fixture-target';
function nodes(value: unknown): Node[] {
  if (Array.isArray(value)) return value.flatMap(nodes);
  if (!value || typeof value !== 'object' || !('type' in value) || !('props' in value)) return [];
  const node = value as Node;
  return [node, ...nodes(node.props.children)];
}
function fixture(viewer: string) {
  let idx = 0,
    active = viewer;
  const slots: unknown[] = [];
  const ids = new Set<string>();
  const retireAuthority = vi.fn();
  const confirm = vi.fn((id: string, yes: boolean) => {
    if (yes) ids.add(id);
    else ids.delete(id);
  });
  const assign = vi.fn();
  type Stub = (scope: CohostScope) => Promise<{
    ok: boolean;
    cohost?: boolean;
    authorityRetired?: boolean;
    unconfirmed?: boolean;
  }>;
  const addCohost = vi.fn<Stub>(() => Promise.resolve({ ok: true, cohost: true }));
  const removeCohost = vi.fn<Stub>(() => Promise.resolve({ ok: true, cohost: false }));
  const context = { Provider: Symbol('roster') };
  const jsx = (type: unknown, props: Node['props']) => ({ type, props });
  const deps: Record<string, unknown> = {
    react: {
      createContext: () => context,
      useContext: () => ({ ids, confirm, retireAuthority }),
      useState: (initial: unknown) => {
        const i = idx++;
        if (!(i in slots))
          slots[i] = typeof initial === 'function' ? (initial as () => unknown)() : initial;
        return [
          slots[i],
          (value: unknown) => {
            slots[i] =
              typeof value === 'function' ? (value as (p: unknown) => unknown)(slots[i]) : value;
          },
        ];
      },
      useRef: (initial: unknown) => {
        const i = idx++;
        if (!(i in slots)) slots[i] = { current: initial };
        return slots[i];
      },
      useEffect: (effect: () => void) => effect(),
    },
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: Symbol('fragment') },
    '@/i18n/client': { useT: () => String },
    '@/app/_post/reactions': { useReactionViewer: () => active },
    '@/app/(app)/events/event-actions': { addCohost, removeCohost },
  };
  const exports = {} as Component;
  (
    compileFunction(code, ['exports', 'require', 'window']) as (
      mod: Component,
      require: (k: string) => unknown,
      window: { location: { assign: typeof assign } },
    ) => void
  )(
    exports,
    (key) => {
      if (!(key in deps)) throw Error('Unexpected cohost fixture dependency ' + key);
      return deps[key];
    },
    { location: { assign } },
  );
  return {
    assign,
    addCohost,
    removeCohost,
    confirm,
    retireAuthority,
    retireViewer: () => {
      active = 'other-viewer';
    },
    provider: () => {
      idx = 0;
      return exports.CohostRosterProvider({
        eventId,
        initialIds: [target],
        viewerId: viewer,
        children: 'Previously authorized private joining URL and attendee roster',
      }) as unknown as Node;
    },
    button: (stepDown = false) => {
      idx = 0;
      const rendered = exports.CohostButton({
        eventId,
        expectedHostId: host,
        viewerId: viewer,
        userId: stepDown ? viewer : target,
        mode: stepDown ? 'step-down' : 'add',
        name: 'Fixture',
      });
      const all = nodes(rendered);
      const btn = all.find((n) => n.type === 'button')?.props;
      return {
        visible: !!btn,
        disabled: !!btn?.disabled,
        invoke: async () => {
          btn?.onClick?.();
          for (let i = 0; i < 8; i++) await Promise.resolve();
        },
      };
    },
  };
}

it('provider immediately detaches previously authorized private page on unknown or confirmed self-stepdown, no stale children', () => {
  for (const confirmed of [false, true]) {
    const f = fixture(actor);
    const before = f.provider();
    expect(before.props.children).toBe(
      'Previously authorized private joining URL and attendee roster',
    );
    before.props.value?.retireAuthority(confirmed);
    const after = f.provider();
    expect(JSON.stringify(after)).not.toContain('Previously authorized private joining URL');
    expect(JSON.stringify(after)).toContain(
      confirmed ? 'events.cohost.stepDownConfirmed' : 'events.cohost.stepDownUnconfirmed',
    );
    expect(after.props.role).toBe(confirmed ? 'status' : 'alert');
  }
  const f = fixture(actor);
  f.provider();
  f.retireViewer();
  expect(JSON.stringify(f.provider())).not.toContain('Previously authorized private joining URL');
});

it('host exact targeted receipt updates just that row and stale last handler cannot send it again', async () => {
  const f = fixture(host);
  const before = f.button();
  await before.invoke();
  await before.invoke();
  expect(f.addCohost).toHaveBeenCalledExactlyOnceWith({
    eventId,
    expectedHostId: host,
    expectedViewerId: host,
    userId: target,
  });
  expect(f.confirm).toHaveBeenCalledExactlyOnceWith(target, true);
  await f.button().invoke();
  expect(f.removeCohost).toHaveBeenCalledTimes(1);
  expect(f.confirm).toHaveBeenLastCalledWith(target, false);
});
it('uncertain stepdown retires entire authority without claiming success or replay; exact own receipt navigates fresh', async () => {
  const f = fixture(actor);
  f.removeCohost.mockResolvedValueOnce({ ok: false, unconfirmed: true });
  const before = f.button(true);
  await before.invoke();
  await before.invoke();
  expect(f.removeCohost).toHaveBeenCalledTimes(1);
  expect(f.retireAuthority).toHaveBeenCalledExactlyOnceWith(false);
  expect(f.assign).not.toHaveBeenCalled();
  const g = fixture(actor);
  g.removeCohost.mockResolvedValueOnce({ ok: true, cohost: false, authorityRetired: true });
  await g.button(true).invoke();
  expect(g.retireAuthority).toHaveBeenCalledExactlyOnceWith(true);
  expect(g.assign).toHaveBeenCalledExactlyOnceWith(`/e/${eventId}`);
});
