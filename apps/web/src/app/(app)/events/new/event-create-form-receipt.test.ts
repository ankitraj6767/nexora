import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import type { EventCreateDraft } from '@/lib/event-create-receipt';

type Form = typeof import('./CreateEventForm').CreateEventForm;
type Props = {
  children?: ReactNode;
  id?: string;
  type?: string;
  disabled?: boolean;
  value?: string;
  role?: string;
  href?: string;
  onChange?: (event: { target: { value: string } }) => void;
  onSubmit?: (event: { preventDefault: () => void }) => void;
};
function nodes(node: ReactNode): ReactElement<Props>[] {
  if (!isValidElement<Props>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(nodes)];
}
const host = '11111111-1111-4111-8111-111111111111';
const event = '22222222-2222-4222-8222-222222222222';
const { outputText } = ts.transpileModule(
  readFileSync(new URL('./CreateEventForm.tsx', import.meta.url), 'utf8'),
  {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
);
function fixture(result: { ok: boolean; eventId?: string; unconfirmed?: boolean; error?: string }) {
  let idx = 0,
    active = host;
  const state: unknown[] = [];
  const createEvent = vi.fn<(body: EventCreateDraft) => Promise<typeof result>>(() =>
    Promise.resolve(result),
  );
  const deps: Record<string, unknown> = {
    react: {
      useState(initial: unknown) {
        const at = idx++;
        if (!(at in state)) state[at] = initial;
        return [
          state[at],
          (value: unknown) => {
            state[at] = value;
          },
        ];
      },
      useRef(current: unknown) {
        const at = idx++;
        if (!(at in state)) state[at] = { current };
        return state[at];
      },
      useEffect(effect: () => void) {
        effect();
      },
    },
    'react/jsx-runtime': { jsx, jsxs, Fragment },
    '@/lib/events': { visibilityExplanation: String, visibilityLabel: String },
    '@/i18n/client': { useT: () => String },
    '@/app/_post/reactions': { useReactionViewer: () => active },
    '../event-actions': { createEvent },
  };
  const exports = {} as { CreateEventForm: Form };
  (
    compileFunction(outputText, ['exports', 'require']) as (
      mod: typeof exports,
      require: (key: string) => unknown,
    ) => void
  )(exports, (key) => {
    if (!(key in deps)) throw Error('Unexpected event form dependency ' + key);
    return deps[key];
  });
  return {
    createEvent,
    retire: () => {
      active = 'other';
    },
    render() {
      idx = 0;
      const all = nodes(exports.CreateEventForm({ expectedViewerId: host, communities: [] }));
      const title = all.find(({ props }) => props.id === 'event-title')?.props;
      const starts = all.find(({ props }) => props.id === 'event-starts')?.props;
      const submit = all.find(
        ({ type, props }) => type === 'button' && props.type === 'submit',
      )?.props;
      const form = all.find(({ type }) => type === 'form')?.props;
      return {
        title: title?.value,
        starts: starts?.value,
        disabled: !submit || !!submit.disabled,
        editTitle: (value: string) => title?.onChange?.({ target: { value } }),
        editStarts: (value: string) => starts?.onChange?.({ target: { value } }),
        error: all.find(({ props }) => props.role === 'alert')?.props.children,
        links: all.filter(({ type }) => type === 'a').map(({ props }) => props.href),
        invoke: async () => {
          form?.onSubmit?.({ preventDefault: vi.fn() });
          for (let i = 0; i < 8; i++) await Promise.resolve();
        },
      };
    },
  };
}

it('lost create receipt retains exact draft, unlocks busy but terminally prevents replay and offers own review', async () => {
  const form = fixture({ ok: false, unconfirmed: true });
  form.render().editTitle('Synthetic event');
  form.render().editStarts('2026-12-28T19:00');
  const attempted = form.render();
  expect(attempted.disabled).toBe(false);
  await attempted.invoke();
  const review = form.render();
  expect(review.title).toBe('Synthetic event');
  expect(review.starts).toBe('2026-12-28T19:00');
  expect(review.disabled).toBe(true);
  expect(review.error).toBe('events.form.creationUnconfirmed');
  expect(review.links).toContain('/events#mine-heading');
  await attempted.invoke();
  expect(form.createEvent).toHaveBeenCalledTimes(1);
});

it('known exact created ID remains a terminal link even if native navigation fails, while retired account never writes', async () => {
  const form = fixture({ ok: true, eventId: event });
  form.render().editTitle('Synthetic event');
  form.render().editStarts('2026-12-28T19:00');
  await form.render().invoke();
  expect(form.render().links).toEqual([`/e/${event}`]);
  expect(form.render().disabled).toBe(true);
  expect(form.createEvent.mock.calls[0]?.[0]).toMatchObject({
    expectedViewerId: host,
    title: 'Synthetic event',
    visibility: 'PUBLIC',
  });
  const retired = fixture({ ok: true, eventId: event });
  retired.render().editTitle('Old owner draft');
  retired.render().editStarts('2026-12-28T19:00');
  const before = retired.render();
  retired.retire();
  expect(retired.render().disabled).toBe(true);
  await before.invoke();
  expect(retired.createEvent).not.toHaveBeenCalled();
});
