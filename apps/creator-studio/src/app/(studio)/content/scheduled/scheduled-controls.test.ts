import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScheduleActionResult } from './actions';
import type { ScheduledMutationReceipt } from './scheduled-receipt';
import * as scheduleCopy from '../schedule-copy';
import * as statusCopy from './status-copy';

const OWNER = '22222222-2222-4222-8222-222222222222';
const POST = '11111111-1111-4111-8111-111111111111';
const BEFORE = '2040-12-13T10:00:00.000Z';

const move =
  vi.fn<(ownerId: string, id: string, instant: string) => Promise<ScheduleActionResult>>();
const publish = vi.fn<(ownerId: string, id: string) => Promise<ScheduleActionResult>>();
const cancel = vi.fn<(ownerId: string, id: string) => Promise<ScheduleActionResult>>();

type Component = typeof import('./ScheduledPostControls').ScheduledPostControls;
type Props = {
  children?: ReactNode;
  type?: string;
  role?: string;
  href?: string;
  target?: string;
  dateTime?: string;
  disabled?: boolean;
  value?: string;
  onClick?: () => void;
  scheduledFor?: string;
  onReceipt?: (receipt: ScheduledMutationReceipt) => void;
  onSubmit?: (event: { preventDefault: () => void }) => void;
  onChange?: (event: { target: { value: string } }) => void;
};

const source = ts.transpileModule(
  readFileSync(new URL('./ScheduledPostControls.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'ScheduledPostControls.tsx',
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  },
).outputText;
const load = compileFunction(source, ['exports', 'require']) as (
  exports: { ScheduledPostControls: Component },
  dependency: (name: string) => unknown,
) => void;

function elements(node: ReactNode): ReactElement<Props>[] {
  if (!isValidElement<Props>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(elements)];
}

function fixture() {
  let at = 0;
  const hooks: unknown[] = [];
  let pending: Promise<void> | undefined;
  const onReceipt = vi.fn();
  const dependencies: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': 'a',
    './status-copy': statusCopy,
    '../schedule-copy': scheduleCopy,
    './actions': { deleteScheduled: cancel, publishNow: publish, reschedulePost: move },
    react: {
      useId: () => 'fixture',
      useState: (initial: unknown) => {
        const slot = at++;
        if (!(slot in hooks))
          hooks[slot] = typeof initial === 'function' ? (initial as () => unknown)() : initial;
        return [
          hooks[slot],
          (value: unknown) => {
            hooks[slot] = value;
          },
        ];
      },
      useRef: (initial: unknown) => {
        const slot = at++;
        if (!(slot in hooks)) hooks[slot] = { current: initial };
        return hooks[slot];
      },
      useEffect: (effect: () => void) => {
        effect();
      },
      useTransition: () => [
        false,
        (fn: () => Promise<void>) => {
          pending = fn();
        },
      ],
    },
  };
  const compiled = {} as { ScheduledPostControls: Component };
  load(compiled, (name) => {
    if (!(name in dependencies)) throw new Error(`Unexpected dependency: ${name}`);
    return dependencies[name];
  });

  function render() {
    at = 0;
    const nodes = elements(
      compiled.ScheduledPostControls({
        ownerId: OWNER,
        postId: POST,
        scheduledFor: BEFORE,
        onReceipt,
      }),
    );
    const button = (label: string) =>
      nodes.find(({ type, props }) => type === 'button' && props.children === label);
    const form = nodes.find(({ type }) => type === 'form')?.props;
    const input = nodes.find(({ props }) => props.type === 'datetime-local')?.props;
    return {
      hasForm: Boolean(form),
      hasPublish: Boolean(button('Publish now')),
      hasDelete: Boolean(button('Delete')),
      currentInput: input?.value,
      error: nodes.find(({ props }) => props.role === 'alert')?.props.children,
      success: nodes.find(({ props }) => props.role === 'status')?.props.children,
      recovery: nodes.find(({ props }) => props.children === 'Check this post’s status')?.props,
      requestedFor: nodes.find(({ type }) => type === 'time')?.props.dateTime,
      choose: (value: string) => input?.onChange?.({ target: { value } }),
      click: async (label: string) => {
        const click = button(label)?.props.onClick;
        if (!click) throw new Error(`No button: ${label}`);
        click();
        await pending;
      },
      submit: async () => {
        if (!form?.onSubmit) throw new Error('No move form');
        form.onSubmit({ preventDefault: vi.fn() });
        await pending;
      },
    };
  }

  return { render, onReceipt };
}

beforeEach(() => vi.resetAllMocks());

describe('scheduled controls recovery states', () => {
  it('preserves the requested time and blocks all subsequent writes after an uncertain move', async () => {
    const view = fixture();
    const local = '2040-12-13T12:00';
    const instant = scheduleCopy.localToInstant(local);
    move.mockResolvedValueOnce({
      error: 'Synthetic uncertain move',
      checkStatus: true,
      recoveryKind: 'move',
      requestedFor: instant,
    });
    view.render().choose(local);
    await view.render().submit();
    expect(move).toHaveBeenCalledExactlyOnceWith(OWNER, POST, instant);
    const uncertain = view.render();
    expect(uncertain.error).toBe('Synthetic uncertain move');
    expect(uncertain.requestedFor).toBe(instant);
    expect(uncertain.recovery).toMatchObject({
      href: `/content/scheduled/${POST}/status`,
      target: '_blank',
    });
    expect(uncertain.hasForm).toBe(false);
    expect(uncertain.hasPublish).toBe(false);
    expect(uncertain.hasDelete).toBe(false);
    expect(publish).not.toHaveBeenCalled();
    expect(cancel).not.toHaveBeenCalled();
    expect(view.onReceipt).not.toHaveBeenCalled();
  });

  it('blocks a rapid second confirmation before React can render pending controls', async () => {
    const view = fixture();
    let settle!: (result: ScheduleActionResult) => void;
    publish.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          settle = resolve;
        }),
    );
    await view.render().click('Publish now');
    const confirm = view.render();
    const first = confirm.click('Publish now');
    const second = confirm.click('Publish now');
    expect(publish).toHaveBeenCalledExactlyOnceWith(OWNER, POST);
    settle({ success: 'Published to the selected audience.' });
    await Promise.all([first, second]);
    expect(view.render().success).toBe('Published to the selected audience.');
  });

  it('catches a lost publish response and offers the read-only status instead of a duplicate publish', async () => {
    const view = fixture();
    publish.mockRejectedValueOnce(new Error('Synthetic browser transport loss'));
    await view.render().click('Publish now');
    await view.render().click('Publish now');
    expect(publish).toHaveBeenCalledExactlyOnceWith(OWNER, POST);
    const uncertain = view.render();
    expect(uncertain.error).toContain('could not confirm publication');
    expect(uncertain.recovery?.href).toBe(`/content/scheduled/${POST}/status`);
    expect(uncertain.hasPublish).toBe(false);
    expect(uncertain.hasForm).toBe(false);
    expect(uncertain.success).toBeUndefined();
  });

  it('keeps valid move and publish behavior distinct from cancellation', async () => {
    const view = fixture();
    const local = '2040-12-13T12:00';
    const moved = {
      postId: POST,
      state: 'SCHEDULED' as const,
      audience: 'PRIVATE' as const,
      scheduledFor: scheduleCopy.localToInstant(local),
    };
    move.mockResolvedValueOnce({ success: 'Moved.', receipt: moved });
    view.render().choose(local);
    await view.render().submit();
    expect(view.render().success).toBe('Moved.');
    expect(view.render().currentInput).toBe(local);
    expect(view.render().hasForm).toBe(true);
    const published = { postId: POST, state: 'PUBLISHED' as const, audience: 'PRIVATE' as const };
    publish.mockResolvedValueOnce({
      success: 'Published to the selected audience.',
      receipt: published,
    });
    await view.render().click('Publish now');
    await view.render().click('Publish now');
    expect(view.render().success).toBe('Published to the selected audience.');
    expect(view.render().hasForm).toBe(false);
    expect(view.render().hasDelete).toBe(false);
    expect(cancel).not.toHaveBeenCalled();
    expect(view.onReceipt).toHaveBeenNthCalledWith(1, moved);
    expect(view.onReceipt).toHaveBeenNthCalledWith(2, published);
  });

  it('preserves the existing cancellation-specific recovery route without another delete', async () => {
    const view = fixture();
    cancel.mockResolvedValueOnce({ error: 'Synthetic uncertain cancel', checkStatus: true });
    await view.render().click('Delete');
    await view.render().click('Delete');
    expect(cancel).toHaveBeenCalledExactlyOnceWith(OWNER, POST);
    expect(view.render().recovery).toMatchObject({ href: `/content/scheduled/${POST}/status` });
    expect(view.render().recovery?.target).toBeUndefined();
    expect(view.render().hasDelete).toBe(false);
    expect(view.render().success).toBeUndefined();
  });
});

it('updates the real scheduled card locally from the exact move/publish receipt before refresh', () => {
  type Card = typeof import('./ScheduledPostCard').ScheduledPostCard;
  const js = ts.transpileModule(
    readFileSync(new URL('./ScheduledPostCard.tsx', import.meta.url), 'utf8'),
    {
      fileName: 'ScheduledPostCard.tsx',
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        jsx: ts.JsxEmit.ReactJSX,
      },
    },
  ).outputText;
  const exports = {} as { ScheduledPostCard: Card };
  const hooks: unknown[] = [];
  let hookAt = 0;
  const dependencies: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    react: {
      useState: (initial: unknown) => {
        const slot = hookAt++;
        if (!(slot in hooks)) hooks[slot] = initial;
        return [
          hooks[slot],
          (value: unknown) => {
            hooks[slot] = value;
          },
        ];
      },
    },
    './ScheduledPostControls': { ScheduledPostControls: 'fixture-controls' },
    './ScheduledCaptionEditor': { ScheduledCaptionEditor: 'fixture-caption' },
  };
  const compile = compileFunction(js, ['exports', 'require']) as (
    output: typeof exports,
    dependency: (name: string) => unknown,
  ) => void;
  compile(exports, (name) => {
    if (!(name in dependencies)) throw new Error(`Unexpected dependency: ${name}`);
    return dependencies[name];
  });
  const render = () => {
    hookAt = 0;
    return elements(
      exports.ScheduledPostCard({
        ownerId: OWNER,
        postId: POST,
        body: 'Synthetic body',
        audience: 'PRIVATE',
        scheduledFor: BEFORE,
        privacyLabel: 'Reply setting: No other people. Reshare setting: Not allowed.',
        mediaLabel: 'Media returned: 1 · Processing: 1',
        placeLabel: 'Place: Synthetic plaza',
      }),
    );
  };
  const current = render();
  expect(current.find(({ type }) => type === 'time')?.props.dateTime).toBe(BEFORE);
  const assertInitialMetadata = (rows: ReturnType<typeof render>) => {
    for (const text of [
      'At last queue read',
      'Media returned: 1 · Processing: 1',
      'Reply setting: No other people. Reshare setting: Not allowed.',
      'Place: Synthetic plaza',
    ])
      expect(rows.some(({ props }) => props.children === text)).toBe(true);
  };
  assertInitialMetadata(current);
  const moved = '2040-12-13T12:00:00.000Z';
  current
    .find(({ type }) => type === 'fixture-controls')
    ?.props.onReceipt?.({
      postId: POST,
      state: 'SCHEDULED',
      audience: 'PRIVATE',
      scheduledFor: moved,
    });
  const updated = render();
  expect(updated.find(({ type }) => type === 'time')?.props.dateTime).toBe(moved);
  expect(updated.some(({ props }) => props.children === 'Only me')).toBe(true);
  assertInitialMetadata(updated);
  updated
    .find(({ type }) => type === 'fixture-controls')
    ?.props.onReceipt?.({
      postId: POST,
      state: 'PUBLISHED',
      audience: 'PRIVATE',
    });
  const published = render();
  expect(published.some(({ props }) => props.children === 'Published')).toBe(true);
  expect(published.some(({ type }) => type === 'time')).toBe(false);
  assertInitialMetadata(published);
});
