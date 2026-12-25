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
import { authorizedEventJoinUrl, exactEventRsvpReceipt } from '@/lib/event-rsvp-receipt';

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
const viewer = '44444444-4444-4444-8444-444444444444';
const anotherViewer = '55555555-5555-4555-8555-555555555555';
const unconfirmed = 'We couldn’t confirm your answer.';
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
  const location = { href: `https://nexora.invalid/e/${event.id}`, reload: vi.fn() };
  let activeOwner = viewer;
  const actual = vi.fn(respondToEvent);
  const imports: Record<string, unknown> = {
    'react/jsx-runtime': { jsx, jsxs },
    '@/i18n/client': { useT: () => t },
    '@/app/(app)/events/event-actions': { respondToEvent: actual },
    '@/lib/event-rsvp-receipt': { authorizedEventJoinUrl, exactEventRsvpReceipt },
    '@/app/_post/reactions': { useReactionViewer: () => activeOwner },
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
    switchOwner(next: string) {
      activeOwner = next;
    },
    render(view = event, owner = viewer) {
      index = 0;
      if (!exported.RsvpControls) throw new Error('Actual RSVP component missing');
      return exported.RsvpControls({ event: view, viewerId: owner });
    },
  };
}
beforeEach(() => vi.resetAllMocks());

it('re-enables Going only when the actual RSVP receipt has committed, even while unrelated RSC stays pending', async () => {
  const s = fixture();
  const server = deferred<EventView>();
  vi.mocked(api).mockResolvedValueOnce({ userId: viewer }).mockReturnValueOnce(server.promise);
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
  expect(vi.mocked(api)).toHaveBeenCalledTimes(2);
});

it('announces a save only when this answer receives its exact confirmation', async () => {
  const s = fixture();
  const live = (view = event) =>
    /<p aria-live="polite"[^>]*>([^<]*)<\/p>/.exec(renderToStaticMarkup(s.render(view)))?.[1];

  expect(live({ ...event, viewerRsvp: 'NOT_GOING' })).toBe('');
  const confirmed = deferred<EventView>();
  vi.mocked(api).mockResolvedValueOnce({ userId: viewer }).mockReturnValueOnce(confirmed.promise);
  button(s.render(), 'Interested').props.onClick();
  expect(live()).toBe('Saving your answer');
  confirmed.resolve({ ...event, viewerRsvp: 'INTERESTED' });
  await s.wait();
  expect(live()).toBe('Your answer is saved.');
  expect(live(other)).toBe('');
  // Returning to that event takes a fresh authorized read; the retired prior receipt cannot revive.
  const settledView: EventView = { ...event, viewerRsvp: 'INTERESTED' };

  const mismatched = deferred<EventView>();
  vi.mocked(api).mockResolvedValueOnce({ userId: viewer }).mockReturnValueOnce(mismatched.promise);
  button(s.render(settledView), "Can't go").props.onClick();
  expect(live(settledView)).toBe('Saving your answer');
  mismatched.resolve({ ...event, viewerRsvp: 'INTERESTED' });
  await s.wait();
  expect(live(settledView)).toBe('');
  expect(renderToStaticMarkup(s.render(settledView))).toContain(unconfirmed);
  expect(button(s.render(settledView), 'Interested').props['aria-pressed']).toBe(true);
  expect(button(s.render(settledView), "Can't go").props.disabled).toBe(true);
  expect(vi.mocked(api)).toHaveBeenCalledTimes(4);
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
    vi.mocked(api).mockResolvedValueOnce({ userId: viewer }).mockReturnValueOnce(server.promise);
    const initial = status === 'INTERESTED' ? start : s.render();
    expect(button(initial, label).props.disabled).toBe(false);
    button(initial, label).props.onClick();
    // Exercise pre-render repeated taps and opposite choice while this receipt is genuinely unresolved.
    button(initial, label).props.onClick();
    button(initial, label === 'Going' ? "Can't go" : 'Going').props.onClick();
    expect(button(s.render(), label).props).toMatchObject({ disabled: true, 'aria-pressed': true });
    expect(renderToStaticMarkup(s.render())).not.toContain(destination);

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
    ['INTERESTED', 'GOING', 'NOT_GOING'].flatMap((status) => [
      ['/api/v1/users/me', { expectedStatus: 200, rejectRedirect: true }],
      [
        `/api/v1/events/${event.id}/rsvp`,
        {
          method: 'POST',
          body: { status },
          expectedStatus: 200,
          noRetry: true,
          rejectRedirect: true,
        },
      ],
    ]),
  );
  expect(vi.mocked(revalidatePath)).not.toHaveBeenCalled();
});

it('ignores a different event or different answer and locks uncertain results without guessing at private results', async () => {
  for (const value of [
    { ...other, viewerRsvp: 'GOING', onlineUrl: destination },
    { ...event, viewerRsvp: 'INTERESTED' },
  ] as const) {
    const s = fixture();
    vi.mocked(api).mockResolvedValueOnce({ userId: viewer }).mockResolvedValueOnce(value);
    button(s.render(), 'Going').props.onClick();
    await s.wait();
    const settled = s.render();
    expect(button(settled, 'Going').props).toMatchObject({
      disabled: true,
      'aria-pressed': false,
    });
    expect(renderToStaticMarkup(settled)).not.toContain(destination);
  }
  const s = fixture();
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: viewer })
    .mockRejectedValueOnce(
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
    vi.mocked(api).mockResolvedValueOnce({ userId: viewer }).mockReturnValueOnce(server.promise);
    button(s.render(), 'Going').props.onClick();
    move(s);
    server.resolve({ ...event, viewerRsvp: 'GOING', onlineUrl: destination });
    await s.wait();
    expect(renderToStaticMarkup(s.render(other))).not.toContain(destination);
    expect(renderToStaticMarkup(s.render())).not.toContain(destination);
  }
});

it('hides an already disclosed link while withdrawing and after a lost commit, until a fresh authorized read', async () => {
  const s = fixture();
  const going: EventView = { ...event, viewerRsvp: 'GOING', onlineUrl: destination };
  expect(renderToStaticMarkup(s.render(going))).toContain(destination);
  const server = deferred<EventView>();
  vi.mocked(api).mockResolvedValueOnce({ userId: viewer }).mockReturnValueOnce(server.promise);
  const initial = s.render(going);
  button(initial, "Can't go").props.onClick();
  expect(renderToStaticMarkup(s.render(going))).not.toContain(destination);
  // A real transport failure after submission is not proof of a refusal.
  server.resolve({ ...event, viewerRsvp: 'NOT_GOING', onlineUrl: destination }); // contradictory private response
  await s.wait();
  expect(renderToStaticMarkup(s.render(going))).not.toContain(destination);
  expect(renderToStaticMarkup(s.render(going))).toContain(unconfirmed);
  expect(button(s.render(going), "Can't go").props.disabled).toBe(true);
  expect(vi.mocked(api)).toHaveBeenCalledTimes(2);
  const fresh: EventView = { ...event, viewerRsvp: 'NOT_GOING' };
  expect(renderToStaticMarkup(s.render(fresh))).not.toContain(destination);
  expect(button(s.render(fresh), "Can't go").props['aria-pressed']).toBe(true);
});

it('retains exact manager eligibility even when host or cohost declines attendance', async () => {
  const s = fixture();
  const manager: EventView = {
    ...event,
    canManage: true,
    viewerRsvp: 'GOING',
    onlineUrl: destination,
  };
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: viewer })
    .mockResolvedValueOnce({ ...manager, viewerRsvp: 'NOT_GOING' });
  button(s.render(manager), "Can't go").props.onClick();
  expect(renderToStaticMarkup(s.render(manager))).not.toContain(destination);
  await s.wait();
  expect(renderToStaticMarkup(s.render(manager))).toContain(destination);
  expect(button(s.render(manager), "Can't go").props['aria-pressed']).toBe(true);
});

it('a current owner swap retires a prior confirmed private link even with the same event and URL', async () => {
  const s = fixture();
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: viewer })
    .mockResolvedValueOnce({ ...event, viewerRsvp: 'GOING', onlineUrl: destination });
  button(s.render(), 'Going').props.onClick();
  await s.wait();
  expect(renderToStaticMarkup(s.render())).toContain(destination);
  s.switchOwner(anotherViewer);
  expect(renderToStaticMarkup(s.render())).not.toContain(destination);
  expect(button(s.render(), 'Going').props).toMatchObject({
    disabled: true,
    'aria-pressed': false,
  });
  s.switchOwner(viewer);
  expect(renderToStaticMarkup(s.render())).not.toContain(destination);
  expect(button(s.render(), 'Going').props.disabled).toBe(true);
  const fresh: EventView = { ...event, viewerRsvp: 'NOT_GOING' };
  expect(renderToStaticMarkup(s.render(fresh))).not.toContain(destination);
  expect(button(s.render(fresh), "Can't go").props.disabled).toBe(false);
});

it('does not write a stale account draft or accept a link on behalf of an unrelated owner', async () => {
  const s = fixture();
  vi.mocked(api).mockResolvedValueOnce({ userId: anotherViewer });
  button(s.render(), 'Going').props.onClick();
  await s.wait();
  expect(vi.mocked(api)).toHaveBeenCalledTimes(1);
  expect(button(s.render(), 'Going').props.disabled).toBe(true);
  expect(renderToStaticMarkup(s.render())).not.toContain(destination);
});

it('retires a confirmed link when a fresh current response denies eligibility and never revives the receipt', async () => {
  const s = fixture();
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: viewer })
    .mockResolvedValueOnce({ ...event, viewerRsvp: 'GOING', onlineUrl: destination });
  button(s.render(), 'Going').props.onClick();
  await s.wait();
  expect(renderToStaticMarkup(s.render())).toContain(destination);
  expect(renderToStaticMarkup(s.render({ ...event, viewerRsvp: 'NOT_GOING' }))).not.toContain(
    destination,
  );
  expect(renderToStaticMarkup(s.render())).not.toContain(destination);
});

it('never reveals an old Going link after the withdrawal response is lost', async () => {
  const s = fixture();
  const going: EventView = { ...event, viewerRsvp: 'GOING', onlineUrl: destination };
  vi.mocked(api)
    .mockResolvedValueOnce({ userId: viewer })
    .mockRejectedValueOnce(new Error('lost response'));
  button(s.render(going), "Can't go").props.onClick();
  expect(renderToStaticMarkup(s.render(going))).not.toContain(destination);
  await s.wait();
  expect(renderToStaticMarkup(s.render(going))).not.toContain(destination);
  expect(button(s.render(going), "Can't go").props.disabled).toBe(true);
  expect(vi.mocked(api)).toHaveBeenCalledTimes(2);
});

it('rejects forbidden, malformed protocol and inconsistent receipt URLs without hiding valid host access', () => {
  expect(
    exactEventRsvpReceipt(
      { ...event, viewerRsvp: 'NOT_GOING', onlineUrl: destination },
      event.id,
      'NOT_GOING',
    ),
  ).toBe(false);
  expect(
    exactEventRsvpReceipt(
      { ...event, viewerRsvp: 'GOING', onlineUrl: 'javascript:invalid' },
      event.id,
      'GOING',
    ),
  ).toBe(false);
  expect(
    authorizedEventJoinUrl({
      ...event,
      viewerRsvp: 'GOING',
      state: 'CANCELLED',
      onlineUrl: destination,
    }),
  ).toBeNull();
  const manager: EventView = {
    ...event,
    viewerRsvp: 'NOT_GOING',
    canManage: true,
    onlineUrl: destination,
  };
  expect(exactEventRsvpReceipt(manager, event.id, 'NOT_GOING')).toBe(true);
  expect(authorizedEventJoinUrl(manager)).toBe(destination);
});
