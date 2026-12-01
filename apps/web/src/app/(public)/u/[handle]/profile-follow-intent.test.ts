import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';

type Component = typeof import('./ProfileActions').ProfileActions;
type Input = Partial<Parameters<Component>[0]>;
type Result = { ok: boolean; error?: string; pending?: boolean };
type Props = {
  children?: ReactNode;
  'aria-pressed'?: boolean;
  onClick?: () => void;
  role?: string;
};

function elements(node: ReactNode): ReactElement<Props>[] {
  if (!isValidElement<Props>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(elements)];
}

const output = ts.transpileModule(
  readFileSync(new URL('./ProfileActions.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'ProfileActions.tsx',
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
const load = compileFunction(output, ['exports', 'require']) as (
  exports: { ProfileActions: Component },
  dependency: (specifier: string) => unknown,
) => void;

function mount() {
  const slots: unknown[] = [];
  let index = 0;
  let stateChanged = false;
  let pending: Promise<void> | undefined;
  let optimism: boolean | undefined;
  const follow = vi.fn<(id: string, handle: string) => Promise<Result>>(() =>
    Promise.resolve({ ok: true }),
  );
  const unfollow = vi.fn<(id: string, handle: string) => Promise<Result>>(() =>
    Promise.resolve({ ok: true }),
  );
  const cancelFriendRequest = vi.fn();
  const track = vi.fn();
  const dep: Record<string, unknown> = {
    react: {
      useState: (initial: unknown) => {
        const at = index++;
        if (!(at in slots)) slots[at] = initial;
        return [
          slots[at],
          (value: unknown) => {
            const next =
              typeof value === 'function'
                ? (value as (prior: unknown) => unknown)(slots[at])
                : value;
            if (Object.is(next, slots[at])) return;
            stateChanged = true;
            slots[at] = next;
          },
        ];
      },
      useOptimistic: (base: boolean) => [
        optimism ?? base,
        (value: boolean) => {
          optimism = value;
        },
      ],
      useTransition: () => [
        Boolean(pending),
        (action: () => Promise<void>) => {
          pending = action().finally(() => {
            optimism = undefined;
            pending = undefined;
          });
        },
      ],
    },
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/navigation': { useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) },
    '@/i18n/client': { useT: () => (key: string) => key },
    '@/app/(app)/ReportDialog': { ReportDialog: () => null },
    '@/app/(app)/graph-actions': { follow, unfollow, cancelFriendRequest },
    '@/app/(app)/messages/messaging-actions': { openDirect: vi.fn() },
    '@/app/_analytics/AnalyticsProvider': { useAnalytics: () => ({ track }) },
  };
  const compiled = {} as { ProfileActions: Component };
  load(compiled, (name) => {
    if (!(name in dep)) throw Error(`Unexpected dependency: ${name}`);
    return dep[name];
  });
  return {
    follow,
    unfollow,
    cancelFriendRequest,
    track,
    render(input: Input = {}) {
      const props = {
        targetId: 'fixture-target',
        handle: 'fixture-handle',
        displayName: 'Fixture name',
        relationshipLabel: 'NONE',
        following: false,
        friends: false,
        closeFriend: false,
        muted: false,
        reasons: [],
        ...input,
      };
      let nodes: ReactElement<Props>[] = [];
      for (let pass = 0; pass < 3; pass++) {
        index = 0;
        stateChanged = false;
        nodes = elements(compiled.ProfileActions(props));
        if (!stateChanged) break;
      }
      if (stateChanged) throw new Error('Unstable profile action render');
      const button = nodes.find(
        ({ type, props: buttonProps }) =>
          type === 'button' && buttonProps['aria-pressed'] !== undefined,
      )?.props;
      if (!button?.onClick) throw new Error('No follow button');
      const action = button.onClick;
      return {
        label: button.children,
        pressed: button['aria-pressed'],
        line: (line: string) => nodes.some(({ props: child }) => child.children === line),
        error: nodes.find(({ props: child }) => child.role === 'alert')?.props.children,
        click: async () => {
          action();
          await pending;
        },
      };
    },
  };
}

const key = (name: string) => `profile.publicActions.${name}`;

describe('profile follow state is not inferred from a friend request', () => {
  it('does not label a friend-only request as a pending follow or send unfollow on Follow', async () => {
    const view = mount();
    const first = view.render({
      relationshipLabel: 'REQUESTED',
      outgoingRequestId: 'fixture-friend',
    });
    await first.click();
    expect(view.unfollow).not.toHaveBeenCalled();
    expect(view.follow).toHaveBeenCalledExactlyOnceWith('fixture-target', 'fixture-handle');
    expect(first.label).toBe(key('follow'));
    expect(first.pressed).toBe(false);
    expect(view.cancelFriendRequest).not.toHaveBeenCalled();
  });

  it('still permits explicitly cancelling its own positively acknowledged pending follow', async () => {
    const view = mount();
    view.follow.mockResolvedValueOnce({ ok: true, pending: true });
    await view.render().click();
    const requested = view.render();
    expect(requested.label).toBe(key('requested'));
    expect(requested.pressed).toBe(true);
    expect(requested.line(key('followPending'))).toBe(true);
    view.unfollow.mockResolvedValueOnce({ ok: false, error: 'Request cancellation refused' });
    await requested.click();
    expect(view.render().label).toBe(key('requested'));
    expect(view.render().error).toBe('Request cancellation refused');
    await view.render().click();
    expect(view.unfollow.mock.calls).toEqual([
      ['fixture-target', 'fixture-handle'],
      ['fixture-target', 'fixture-handle'],
    ]);
    expect(view.render().label).toBe(key('follow'));
    expect(view.render().line(key('followPending'))).toBe(false);
  });

  it('takes a newly active authoritative follow over an earlier pending receipt without a write', async () => {
    const view = mount();
    view.follow.mockResolvedValueOnce({ ok: true, pending: true });
    await view.render().click();
    const active = view.render({ relationshipLabel: 'FOLLOWING', following: true });
    expect(active.label).toBe(key('following'));
    expect(active.line(key('followPending'))).toBe(false);
    expect(view.unfollow).not.toHaveBeenCalled();
    expect(view.render().label).toBe(key('follow'));
  });

  it('does not carry a known pending request to another profile', async () => {
    const view = mount();
    view.follow.mockResolvedValueOnce({ ok: true, pending: true });
    await view.render().click();
    const updated = view.render({ targetId: 'another-fixture', handle: 'another-handle' });
    expect(updated.label).toBe(key('follow'));
    expect(updated.line(key('followPending'))).toBe(false);
    expect(view.unfollow).not.toHaveBeenCalled();
  });

  it('does not display a follow receipt after a refused request', async () => {
    const view = mount();
    view.follow.mockResolvedValueOnce({ ok: false, error: 'Follow refused' });
    await view.render().click();
    expect(view.render().label).toBe(key('follow'));
    expect(view.render().line(key('followPending'))).toBe(false);
    expect(view.render().error).toBe('Follow refused');
    expect(view.track).not.toHaveBeenCalled();
  });
});
