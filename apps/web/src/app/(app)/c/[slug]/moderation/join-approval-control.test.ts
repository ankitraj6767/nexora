import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import type { ReactElement, ReactNode } from 'react';
import { jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import ts from 'typescript';
import en from '@/i18n/messages/en.json';
import { createTranslator } from '@/i18n/translate';
import type { ActionResult } from '../../../actions';

type Actions = typeof import('./JoinRequestActions').JoinRequestActions;
type Props = Parameters<Actions>[0];
type Button = ReactElement<{ onClick?: () => void; disabled?: boolean; children?: ReactNode }>;

const props: Props = {
  scope: {
    communityId: 'synthetic-community',
    slug: 'fixture',
    requestId: 'synthetic-request',
    userId: 'synthetic-applicant',
    viewerId: 'synthetic-moderator',
    viewerRole: 'MODERATOR',
    createdAt: '2026-12-26T12:00:00Z',
  },
  applicantName: 'Synthetic applicant',
  allowApproval: true,
};
const href = 'https://nexora.invalid/c/fixture/moderation?cursor=page&before=older#queue-heading';
const t = createTranslator('en', en);

function button(node: ReactNode, name: string): Button | undefined {
  if (Array.isArray(node)) {
    return (node as ReactNode[]).map((child) => button(child, name)).find(Boolean);
  }
  if (!node || typeof node !== 'object' || !('props' in node)) return;
  const element = node as Button;
  if (element.type === 'button' && element.props.children === name) return element;
  return button(element.props.children, name);
}

function fixture() {
  const state: unknown[] = [];
  const effects = new Map<number, { deps: readonly unknown[]; cleanup?: (() => void) | void }>();
  let effectWork: (() => void)[] = [];
  let offset = 0;
  let work: Promise<void> | undefined;
  let transitionPending = false;
  let activeActor = props.scope.viewerId;
  let rosterLock = false;
  const retire = vi.fn();
  const context = {
    begin: () => {
      if (rosterLock) return false;
      rosterLock = true;
      return true;
    },
    release: () => {
      rosterLock = false;
    },
    retire,
  };
  let release!: (value: ActionResult) => void;
  let reject!: (error: Error) => void;
  const response = new Promise<ActionResult>((resolve, fail) => {
    release = resolve;
    reject = fail;
  });
  const approve = vi.fn(() => response);
  const deny = vi.fn(() => response);
  const refresh = vi.fn();
  const reload = vi.fn();
  const location = { href, reload };
  const deps: Record<string, unknown> = {
    react: {
      useState(initial: unknown) {
        const slot = offset++;
        if (!(slot in state)) state[slot] = initial;
        return [
          state[slot],
          (value: unknown) => {
            state[slot] =
              typeof value === 'function'
                ? (value as (current: unknown) => unknown)(state[slot])
                : value;
          },
        ];
      },
      useRef(initial: unknown) {
        const slot = offset++;
        if (!(slot in state)) state[slot] = { current: initial };
        return state[slot];
      },
      useEffect(effect: () => (() => void) | void, deps: readonly unknown[]) {
        const slot = offset++;
        const old = effects.get(slot);
        if (old && deps.every((value, i) => value === old.deps[i])) return;
        effectWork.push(() => {
          old?.cleanup?.();
          effects.set(slot, { deps, cleanup: effect() });
        });
      },
      useTransition: () => [
        transitionPending,
        (transition: () => Promise<void>) => {
          work = transition();
        },
      ],
    },
    'react/jsx-runtime': { jsx, jsxs },
    '@/app/_post/reactions': { useReactionViewer: () => activeActor },
    './ModerationScope': { useModerationScope: () => context },
    '@/i18n/client': { useT: () => t },
    '../../../communities/community-moderation-actions': {
      approveJoinRequest: approve,
      denyJoinRequest: deny,
    },
  };
  const source = readFileSync(new URL('./JoinRequestActions.tsx', import.meta.url), 'utf8');
  const output = ts.transpileModule(source, {
    fileName: 'JoinRequestActions.tsx',
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const exported: { JoinRequestActions?: Actions } = {};
  const compile = compileFunction(output, ['exports', 'require', 'window']) as (
    mod: typeof exported,
    load: (name: string) => unknown,
    win: { location: typeof location },
  ) => void;
  compile(
    exported,
    (name) => {
      if (!(name in deps)) throw new Error(`Unexpected dependency: ${name}`);
      return deps[name];
    },
    { location },
  );

  function commit() {
    effectWork.forEach((effect) => effect());
    effectWork = [];
  }
  function render(current: Props = props, shouldCommit = true) {
    offset = 0;
    if (!exported.JoinRequestActions) throw new Error('Actual controls missing');
    const tree = exported.JoinRequestActions(current);
    if (shouldCommit) commit();
    return tree;
  }
  return {
    render,
    commit,
    approve,
    deny,
    refresh,
    retire,
    swap: () => {
      activeActor = 'other';
    },
    reload,
    location,
    release,
    reject,
    pending: () => work,
    indicator: (value: boolean) => {
      transitionPending = value;
    },
    unmount() {
      for (const effect of effects.values()) effect.cleanup?.();
      effects.clear();
    },
  };
}

function click(node: ReactNode, name: string) {
  const handler = button(node, name)?.props.onClick;
  if (!handler) throw new Error(`Actual ${name} control not found`);
  handler();
}

it('disables both updated ordinary controls during the pre-render activation race', () => {
  const s = fixture();
  const earlier = s.render();
  click(earlier, 'Approve');
  click(earlier, 'Deny');
  click(earlier, 'Approve');
  const view = s.render();
  expect(button(view, 'Approving…')?.props.disabled).toBe(true);
  expect(button(view, 'Deny')?.props.disabled).toBe(true);
  expect(s.approve).toHaveBeenCalledTimes(1);
  expect(s.deny).not.toHaveBeenCalled();
  expect(s.reload).not.toHaveBeenCalled();
});

it('keeps both controls locked after settlement but before passive reconciliation', async () => {
  const s = fixture();
  const earlier = s.render();
  click(earlier, 'Approve');
  s.release({ ok: true });
  await s.pending();
  const beforeEffect = s.render(props, false);
  expect(button(beforeEffect, 'Approving…')?.props.disabled).toBe(true);
  expect(button(beforeEffect, 'Deny')?.props.disabled).toBe(true);
  click(earlier, 'Deny'); // already captured before disabled controls rendered
  click(earlier, 'Approve');
  expect(renderToStaticMarkup(s.render(props, false))).not.toContain('Deny Synthetic applicant?');
  expect(s.deny).not.toHaveBeenCalled();
  expect(s.approve).toHaveBeenCalledTimes(1);
  expect(s.reload).not.toHaveBeenCalled();
  s.commit();
  expect(s.reload).toHaveBeenCalledExactlyOnceWith();
  expect(s.approve).toHaveBeenCalledExactlyOnceWith(props.scope);
  expect(s.location.href).toBe(href);
  expect(s.refresh).not.toHaveBeenCalled();
  s.render();
  expect(s.reload).toHaveBeenCalledTimes(1);
});

it('guards a captured inline Deny confirmation both before and after exact approval settles', async () => {
  const s = fixture();
  const earlier = s.render();
  click(earlier, 'Deny');
  const confirmation = s.render();
  click(earlier, 'Approve');
  const inFlight = s.render();
  expect(button(inFlight, 'Deny')?.props.disabled).toBe(true);
  expect(button(inFlight, 'Cancel')?.props.disabled).toBe(true);
  click(confirmation, 'Deny');
  s.release({ ok: true });
  await s.pending();
  expect(button(s.render(props, false), 'Deny')?.props.disabled).toBe(true);
  click(confirmation, 'Deny');
  expect(s.deny).not.toHaveBeenCalled();
  expect(s.approve).toHaveBeenCalledTimes(1);
  expect(s.reload).not.toHaveBeenCalled();
  s.commit();
  expect(s.reload).toHaveBeenCalledTimes(1);
});

it('discards a settled receipt if query/hash changes before commit, including on returning to the original URL', async () => {
  for (const makeOther of [
    () => href.replace('page', 'other'),
    () => href.replace('#queue-heading', '#log'),
  ]) {
    const s = fixture();
    click(s.render(), 'Approve');
    s.release({ ok: true });
    await s.pending();
    s.location.href = makeOther();
    const other = s.render();
    expect(button(other, 'Approve')?.props.disabled).toBe(false);
    expect(button(other, 'Deny')?.props.disabled).toBe(false);
    s.location.href = href;
    expect(button(s.render(), 'Approve')?.props.disabled).toBe(false);
    expect(s.reload).not.toHaveBeenCalled();
    expect(s.refresh).not.toHaveBeenCalled();
    expect(s.approve).toHaveBeenCalledTimes(1);
  }
});

it('does not affect a later request or reload a replacement/unmounted panel after late settlement', async () => {
  for (const move of [
    (s: ReturnType<typeof fixture>) => {
      const next = { ...props, scope: { ...props.scope, requestId: 'later-request' } };
      const view = s.render(next);
      expect(button(view, 'Approve')?.props.disabled).toBe(false);
      expect(button(view, 'Deny')?.props.disabled).toBe(false);
      click(view, 'Deny');
      expect(renderToStaticMarkup(s.render(next))).toContain('Deny Synthetic applicant?');
    },
    (s: ReturnType<typeof fixture>) => {
      s.render({ ...props, scope: { ...props.scope, communityId: 'later-community' } });
    },
    (s: ReturnType<typeof fixture>) => {
      s.unmount();
    },
  ]) {
    const s = fixture();
    click(s.render(), 'Approve');
    move(s);
    s.release({ ok: true });
    await s.pending();
    s.render();
    expect(s.reload).not.toHaveBeenCalled();
    expect(s.refresh).not.toHaveBeenCalled();
    expect(s.approve).toHaveBeenCalledTimes(1);
  }
});

it('definite refusal releases controls, ambiguous transport remains locked and review only', async () => {
  for (const refusal of [true, false]) {
    const s = fixture();
    const initial = s.render();
    click(initial, 'Approve');
    if (refusal) s.release({ ok: false, error: 'Synthetic refusal.' });
    else s.reject(new Error('Synthetic transport error'));
    await s.pending();
    const view = s.render();
    expect(renderToStaticMarkup(view)).toContain(
      refusal ? 'Synthetic refusal.' : t('communityModeration.decisionUnconfirmed'),
    );
    expect(button(view, refusal ? 'Approve' : 'Approving…')?.props.disabled).toBe(!refusal);
    expect(button(view, 'Deny')?.props.disabled).toBe(!refusal);
    expect(s.reload).not.toHaveBeenCalled();
    expect(s.refresh).not.toHaveBeenCalled();
    expect(s.approve).toHaveBeenCalledTimes(1);
    if (!refusal) {
      click(initial, 'Approve');
      expect(s.approve).toHaveBeenCalledTimes(1);
      expect(s.retire).toHaveBeenCalledExactlyOnceWith(false);
    }
  }
});
it('standalone denial has locked controls, native receipt and exact current URL reconciliation', async () => {
  const s = fixture();
  click(s.render(), 'Deny');
  const confirmation = s.render();
  expect(renderToStaticMarkup(confirmation)).toContain('Deny Synthetic applicant?');
  click(confirmation, 'Deny');
  const pending = s.render();
  expect(button(pending, 'Denying…')?.props.disabled).toBe(true);
  expect(button(pending, 'Cancel')?.props.disabled).toBe(true);
  click(confirmation, 'Deny');
  s.release({ ok: true });
  await s.pending();
  expect(s.deny).toHaveBeenCalledExactlyOnceWith(props.scope, '');
  expect(s.approve).not.toHaveBeenCalled();
  expect(s.reload).not.toHaveBeenCalled();
  const before = s.render(props, false);
  expect(button(before, 'Denying…')?.props.disabled).toBe(true);
  s.commit();
  expect(s.reload).toHaveBeenCalledExactlyOnceWith();
  expect(s.location.href).toBe(href);
  expect(s.refresh).not.toHaveBeenCalled();
});
it('quarantined approval is disabled while existing denial remains available and actor swap retires controls', () => {
  const s = fixture();
  const view = s.render({ ...props, allowApproval: false });
  expect(button(view, 'Approve')?.props.disabled).toBe(true);
  click(view, 'Approve');
  expect(s.approve).not.toHaveBeenCalled();
  expect(button(view, 'Deny')?.props.disabled).toBe(false);
  s.swap();
  expect(s.render()).toBeNull();
  click(view, 'Deny');
  expect(s.deny).not.toHaveBeenCalled();
});
