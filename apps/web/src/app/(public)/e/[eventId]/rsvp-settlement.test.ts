import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import type { ReactElement, ReactNode } from 'react';
import { jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi, beforeEach } from 'vitest';
import ts from 'typescript';
import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import { respondToEvent } from '@/app/(app)/events/event-actions';
import type { EventView } from '@/lib/types';
import en from '@/i18n/messages/en.json';
import { createTranslator } from '@/i18n/translate';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));

type View = typeof import('./RsvpControls').RsvpControls;
type Button = ReactElement<{
  onClick: () => void;
  disabled: boolean;
  'aria-pressed': boolean;
  children?: ReactNode;
}>;
const destination = 'https://meeting.invalid/ordinary-fixture';
const event: EventView = {
  id: '11111111-1111-4111-8111-111111111111',
  hostId: '22222222-2222-4222-8222-222222222222',
  title: 'Synthetic online event',
  visibility: 'PUBLIC',
  startsAt: '2026-12-01T08:00:00Z',
  timezone: 'UTC',
  online: true,
  goingCount: 1,
  interestedCount: 0,
  state: 'SCHEDULED',
  cohostIds: [],
  viewerInvited: false,
  canManage: false,
  createdAt: '2026-11-01T08:00:00Z',
};
const other = { ...event, id: '33333333-3333-4333-8333-333333333333' };
const t = createTranslator('en', en);
const { outputText } = ts.transpileModule(
  readFileSync(new URL('./RsvpControls.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'RsvpControls.tsx',
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  },
);
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function button(element: ReactNode, label: string): Button {
  function search(node: ReactNode): Button | undefined {
    if (Array.isArray(node)) return (node as ReactNode[]).map(search).find(Boolean);
    if (typeof node !== 'object' || !node || !('props' in node)) return undefined;
    const e = node as Button;
    return e.type === 'button' && e.props.children === label ? e : search(e.props.children);
  }
  const result = search(element);
  if (!result) throw new Error(`Missing actual ${label} control`);
  return result;
}

function fixture() {
  const state: unknown[] = [];
  let index = 0;
  let transitionBusy = false;
  let optimistic: unknown;
  let continuation: Promise<void> | undefined;
  let cleanup: (() => void) | void;
  let effectStarted = false;
  const location = { href: `https://nexora.invalid/e/${event.id}` };
  const actual = vi.fn(respondToEvent);
  const imports: Record<string, unknown> = {
    'react/jsx-runtime': { jsx, jsxs },
    '@/i18n/client': { useT: () => t },
    '@/app/(app)/events/event-actions': { respondToEvent: actual },
    react: {
      useState(initial: unknown) {
        const slot = index++;
        if (!(slot in state)) state[slot] = initial;
        return [
          state[slot],
          (value: unknown) => {
            state[slot] =
              typeof value === 'function'
                ? (value as (prior: unknown) => unknown)(state[slot])
                : value;
          },
        ];
      },
      useRef(initial: unknown) {
        const slot = index++;
        if (!(slot in state)) state[slot] = { current: initial };
        return state[slot];
      },
      useEffect(effect: () => (() => void) | void) {
        if (!effectStarted) {
          effectStarted = true;
          cleanup = effect();
        }
      },
      useOptimistic(initial: unknown) {
        return [
          optimistic ?? initial,
          (value: unknown) => {
            optimistic = value;
          },
        ];
      },
      useTransition() {
        return [
          transitionBusy,
          (fn: () => Promise<void>) => {
            // Independent RSC work intentionally remains pending even after the actual action resolves.
            transitionBusy = true;
            continuation = fn();
          },
        ];
      },
    },
  };
  const exported: { RsvpControls?: View } = {};
  const compile = compileFunction(outputText, ['exports', 'require', 'window']) as (
    mod: typeof exported,
    load: (name: string) => unknown,
    win: { location: typeof location },
  ) => void;
  compile(
    exported,
    (name) => {
      if (!(name in imports)) throw new Error(`Unexpected dependency: ${name}`);
      return imports[name];
    },
    { location },
  );
  return {
    actual,
    location,
    outstanding: () => transitionBusy,
    wait: () => continuation,
    unmount: () => cleanup?.(),
    render(view = event) {
      index = 0;
      if (!exported.RsvpControls) throw new Error('Actual RSVP component missing');
      return exported.RsvpControls({ event: view });
    },
  };
}
beforeEach(() => vi.resetAllMocks());

it('re-enables Going only when the actual RSVP receipt has committed, even while unrelated RSC stays pending', async () => {
  const s = fixture();
  const server = deferred<EventView>();
  vi.mocked(api).mockReturnValueOnce(server.promise);
  button(s.render(), 'Going').props.onClick();
  expect(button(s.render(), 'Going').props.disabled).toBe(true);
  expect(renderToStaticMarkup(s.render())).not.toContain(destination);
  server.resolve({ ...event, viewerRsvp: 'GOING', onlineUrl: destination });
  await s.wait();
  expect(await s.actual.mock.results[0]?.value).toMatchObject({
    ok: true,
    event: { id: event.id, viewerRsvp: 'GOING' },
  });
  expect(s.outstanding()).toBe(true);
  expect(renderToStaticMarkup(s.render())).toContain(destination);
  expect(button(s.render(), 'Going').props.disabled).toBe(false);
  expect(vi.mocked(api)).toHaveBeenCalledTimes(1);
});

it('announces a save only when this answer receives its exact confirmation', async () => {
  const s = fixture();
  const live = (view = event) =>
    /<p aria-live="polite"[^>]*>([^<]*)<\/p>/.exec(renderToStaticMarkup(s.render(view)))?.[1];

  expect(live({ ...event, viewerRsvp: 'NOT_GOING' })).toBe('');
  const confirmed = deferred<EventView>();
  vi.mocked(api).mockReturnValueOnce(confirmed.promise);
  button(s.render(), 'Interested').props.onClick();
  expect(live()).toBe('Saving your answer');
  confirmed.resolve({ ...event, viewerRsvp: 'INTERESTED' });
  await s.wait();
  expect(live()).toBe('Your answer is saved.');
  expect(live(other)).toBe('');

  const mismatched = deferred<EventView>();
  vi.mocked(api).mockReturnValueOnce(mismatched.promise);
  button(s.render(), "Can't go").props.onClick();
  expect(live()).toBe('Saving your answer');
  mismatched.resolve({ ...event, viewerRsvp: 'INTERESTED' });
  await s.wait();
  expect(live()).toBe('');
  expect(renderToStaticMarkup(s.render())).toContain('We could not save your answer.');
  expect(button(s.render(), 'Interested').props['aria-pressed']).toBe(true);
  expect(vi.mocked(api)).toHaveBeenCalledTimes(2);
});

it('settles each exact authenticated answer independently of held RSC work, disclosing only the authoritative Going URL', async () => {
  const s = fixture();
  const start = s.render();
  for (const [status, label] of [
    ['INTERESTED', 'Interested'],
    ['GOING', 'Going'],
    ['NOT_GOING', "Can't go"],
  ] as const) {
    const server = deferred<EventView>();
    vi.mocked(api).mockReturnValueOnce(server.promise);
    const initial = status === 'INTERESTED' ? start : s.render();
    expect(button(initial, label).props.disabled).toBe(false);
    button(initial, label).props.onClick();
    // Exercise pre-render repeated taps and opposite choice while this receipt is genuinely unresolved.
    button(initial, label).props.onClick();
    button(initial, label === 'Going' ? "Can't go" : 'Going').props.onClick();
    expect(button(s.render(), label).props).toMatchObject({ disabled: true, 'aria-pressed': true });
    if (status !== 'NOT_GOING') expect(renderToStaticMarkup(s.render())).not.toContain(destination);

    server.resolve({
      ...event,
      viewerRsvp: status,
      ...(status === 'GOING' ? { onlineUrl: destination } : {}),
    });
    await s.wait();
    // This is the resolved result of the actual use-server function, backed only by the inert API fixture.
    expect(await s.actual.mock.results.at(-1)?.value).toMatchObject({
      ok: true,
      event: { id: event.id, viewerRsvp: status },
    });
    expect(s.outstanding()).toBe(true);
    const settled = s.render();
    expect(button(settled, label).props).toMatchObject({ disabled: false, 'aria-pressed': true });
    if (status === 'GOING') expect(renderToStaticMarkup(settled)).toContain(destination);
    else expect(renderToStaticMarkup(settled)).not.toContain(destination);
  }
  expect(vi.mocked(api).mock.calls).toEqual(
    ['INTERESTED', 'GOING', 'NOT_GOING'].map((status) => [
      `/api/v1/events/${event.id}/rsvp`,
      {
        method: 'POST',
        body: { status },
      },
    ]),
  );
  expect(vi.mocked(revalidatePath).mock.calls).toEqual([
    ['/events'],
    [`/e/${event.id}`],
    ['/events'],
    [`/e/${event.id}`],
    ['/events'],
    [`/e/${event.id}`],
  ]);
});

it('ignores a different event, different answer, or refused action and unlocks without guessing at private results', async () => {
  for (const value of [
    { ...other, viewerRsvp: 'GOING', onlineUrl: destination },
    { ...event, viewerRsvp: 'INTERESTED' },
  ] as const) {
    const s = fixture();
    vi.mocked(api).mockResolvedValueOnce(value);
    button(s.render(), 'Going').props.onClick();
    await s.wait();
    const settled = s.render();
    expect(button(settled, 'Going').props).toMatchObject({
      disabled: false,
      'aria-pressed': false,
    });
    expect(renderToStaticMarkup(settled)).not.toContain(destination);
  }
  const s = fixture();
  vi.mocked(api).mockRejectedValueOnce(
    new ApiError(403, { error: { code: 'REFUSED', message: 'Synthetic RSVP refusal' } }, ''),
  );
  button(s.render(), 'Going').props.onClick();
  await s.wait();
  expect(renderToStaticMarkup(s.render())).toContain('Synthetic RSVP refusal');
  expect(button(s.render(), 'Going').props.disabled).toBe(false);
});

it('ignores late results when the event view moves or unmounts and does not expose the destination in a later event', async () => {
  for (const move of [
    (s: ReturnType<typeof fixture>) => {
      s.location.href += '#another-view';
    },
    (s: ReturnType<typeof fixture>) => {
      s.unmount();
    },
  ]) {
    const s = fixture();
    const server = deferred<EventView>();
    vi.mocked(api).mockReturnValueOnce(server.promise);
    button(s.render(), 'Going').props.onClick();
    move(s);
    server.resolve({ ...event, viewerRsvp: 'GOING', onlineUrl: destination });
    await s.wait();
    expect(renderToStaticMarkup(s.render(other))).not.toContain(destination);
    expect(renderToStaticMarkup(s.render())).not.toContain(destination);
  }
});
