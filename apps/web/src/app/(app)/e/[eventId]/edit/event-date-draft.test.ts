import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';
import type { EventView } from '@/lib/types';
import { eventEditBase, sameEventEditBase } from '@/lib/event-update-receipt';

type Form = typeof import('./EditEventForm').EditEventForm;
type Scope = Parameters<typeof import('../../../events/event-actions').updateEvent>[0];
type Patch = Parameters<typeof import('../../../events/event-actions').updateEvent>[1];
const viewer = 'fixture-manager';
type Props = {
  children?: ReactNode;
  id?: string;
  role?: string;
  value?: string;
  disabled?: boolean;
  href?: string;
  type?: string;
  onChange?: (event: { target: { value: string } }) => void;
  onSubmit?: (event: { preventDefault: () => void }) => void;
};
const event: EventView = {
  id: 'fixture-event',
  hostId: 'fixture-host',
  title: 'Original title',
  description: 'Original details',
  visibility: 'PRIVATE',
  startsAt: new Date('2030-09-12T11:25:37').toISOString(),
  endsAt: new Date('2030-09-12T13:00:25').toISOString(),
  timezone: 'UTC',
  online: false,
  goingCount: 0,
  interestedCount: 0,
  state: 'SCHEDULED',
  cohostIds: [],
  viewerInvited: false,
  canManage: true,
  createdAt: '2029-01-01T00:00:00Z',
};

const output = ts.transpileModule(
  readFileSync(new URL('./EditEventForm.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'EditEventForm.tsx',
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
const load = compileFunction(output, ['exports', 'require', 'window']) as (
  module: { EditEventForm: Form },
  dependency: (specifier: string) => unknown,
  window: { location: { assign: (url: string) => void } },
) => void;

function elements(node: ReactNode): ReactElement<Props>[] {
  if (!isValidElement<Props>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(elements)];
}

function mount() {
  const hooks: unknown[] = [];
  const effects: (() => void)[] = [];
  let index = 0;
  let activeViewer = viewer;
  const navigate = vi.fn();
  const updateEvent = vi.fn<
    (
      scope: Scope,
      changes: Patch,
    ) => Promise<{ ok: boolean; error?: string; unconfirmed?: boolean }>
  >(() => Promise.resolve({ ok: true }));
  const dependencies: Record<string, unknown> = {
    react: {
      useState: (initial: unknown) => {
        const at = index++;
        if (!(at in hooks)) hooks[at] = initial;
        return [
          hooks[at],
          (value: unknown) => {
            hooks[at] = value;
          },
        ];
      },
      useEffect: (run: () => void, deps: readonly unknown[]) => {
        const at = index++;
        const last = hooks[at] as readonly unknown[] | undefined;
        if (last && deps.every((value, n) => Object.is(value, last[n]))) return;
        hooks[at] = deps;
        effects.push(run);
      },
      useRef: (initial: unknown) => {
        const at = index++;
        if (!(at in hooks)) hooks[at] = { current: initial };
        return hooks[at];
      },
    },
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    '@/app/_post/reactions': { useReactionViewer: () => activeViewer },
    '@/lib/event-update-receipt': { eventEditBase, sameEventEditBase },
    '@/lib/events': { visibilityLabel: () => '', visibilityExplanation: () => '' },
    '@/i18n/client': { useT: () => (key: string) => key },
    '../../../events/event-actions': { updateEvent },
  };
  const compiled = {} as { EditEventForm: Form };
  load(
    compiled,
    (key) => {
      if (!(key in dependencies)) throw Error(`Unexpected dependency: ${key}`);
      return dependencies[key];
    },
    { location: { assign: navigate } },
  );
  function render(current: EventView = event) {
    index = 0;
    let nodes = elements(compiled.EditEventForm({ event: current, viewerId: viewer }));
    if (effects.length > 0) {
      effects.splice(0).forEach((run) => run());
      index = 0;
      nodes = elements(compiled.EditEventForm({ event: current, viewerId: viewer }));
    }
    const field = (name: string) => nodes.find(({ props }) => props.id === `edit-${name}`)?.props;
    const form = nodes.find(({ type }) => type === 'form')?.props;
    const submit = nodes.find(({ type, props }) => type === 'button' && props.type === 'submit');
    return {
      start: field('starts')?.value,
      title: field('title')?.value,
      change: (name: 'title' | 'starts' | 'ends', value: string) => {
        const input = field(name);
        if (!input?.onChange) throw Error(`Missing field ${name}`);
        input.onChange({ target: { value } });
      },
      error: nodes.find(({ props }) => props.role === 'alert')?.props.children,
      links: nodes.filter(({ type }) => type === 'a').map(({ props }) => props.href),
      canSubmit: submit?.props.disabled === false,
      async submit() {
        if (!form?.onSubmit) throw Error('Missing form');
        form.onSubmit({ preventDefault: vi.fn() });
        for (let i = 0; i < 8; i++) await Promise.resolve();
      },
    };
  }
  return {
    render,
    updateEvent,
    navigate,
    retire: () => {
      activeViewer = 'other';
    },
  };
}

describe('event time edits can be temporarily incomplete', () => {
  it('lets a host clear the required start, keeps related edits, and saves only once corrected', async () => {
    const form = mount();
    form.render().change('title', 'Retained title draft');
    form.render().change('starts', '');
    const editing = form.render();
    expect(editing.start).toBe('');
    expect(editing.title).toBe('Retained title draft');
    expect(editing.canSubmit).toBe(false);
    await editing.submit();
    expect(form.updateEvent).not.toHaveBeenCalled();
    expect(form.navigate).not.toHaveBeenCalled();

    editing.change('starts', '2030-09-12T12:10');
    const repaired = form.render();
    expect(repaired.canSubmit).toBe(true);
    await repaired.submit();
    expect(form.updateEvent).toHaveBeenCalledExactlyOnceWith(
      {
        eventId: event.id,
        expectedHostId: event.hostId,
        expectedViewerId: viewer,
        base: eventEditBase(event),
      },
      {
        title: 'Retained title draft',
        startsAt: new Date('2030-09-12T12:10').toISOString(),
        endsAt: eventEditBase(event).endsAt,
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      },
    );
    expect(form.navigate).toHaveBeenCalledExactlyOnceWith('/e/fixture-event');
  });

  it('does not serialize an invalid nonempty start or end', async () => {
    for (const field of ['starts', 'ends'] as const) {
      const form = mount();
      form.render().change(field, 'not-a-local-date');
      const editing = form.render();
      expect(editing.canSubmit).toBe(false);
      await editing.submit();
      expect(form.updateEvent).not.toHaveBeenCalled();
      expect(form.navigate).not.toHaveBeenCalled();
    }
  });

  it('does not rewrite an untouched time while saving a title', async () => {
    const form = mount();
    form.render().change('title', 'A different title');
    await form.render().submit();
    expect(form.updateEvent).toHaveBeenCalledExactlyOnceWith(
      {
        eventId: event.id,
        expectedHostId: event.hostId,
        expectedViewerId: viewer,
        base: eventEditBase(event),
      },
      {
        title: 'A different title',
      },
    );
  });

  it('keeps original exact start seconds and original zone when only the end changes', async () => {
    const form = mount();
    form.render().change('ends', '2030-09-12T15:00');
    await form.render().submit();
    expect(form.updateEvent).toHaveBeenCalledExactlyOnceWith(
      {
        eventId: event.id,
        expectedHostId: event.hostId,
        expectedViewerId: viewer,
        base: eventEditBase(event),
      },
      {
        startsAt: eventEditBase(event).startsAt,
        endsAt: new Date('2030-09-12T15:00').toISOString(),
        timezone: event.timezone,
      },
    );
  });
  it('unknown save preserves draft, offers review and rejects stale handler replay; retired actor cannot write', async () => {
    const form = mount();
    form.updateEvent.mockResolvedValueOnce({ ok: false, unconfirmed: true });
    form.render().change('title', 'Unknown edit draft');
    const attempted = form.render();
    await attempted.submit();
    const current = form.render();
    expect(current.title).toBe('Unknown edit draft');
    expect(current.canSubmit).toBe(false);
    expect(current.error).toBe('events.form.updateUnconfirmed');
    expect(current.links).toContain('/e/fixture-event');
    await attempted.submit();
    expect(form.updateEvent).toHaveBeenCalledTimes(1);
    expect(form.navigate).not.toHaveBeenCalled();
    const retired = mount();
    retired.render().change('title', 'Old owner draft');
    const old = retired.render();
    retired.retire();
    expect(retired.render().canSubmit).toBe(false);
    await old.submit();
    expect(retired.updateEvent).not.toHaveBeenCalled();
  });
  it('fresh changed actual authorized source freezes old draft without replacing its values', () => {
    const form = mount();
    form.render().change('title', 'Old draft');
    const newer = form.render({ ...event, title: 'Newer actual title' });
    expect(newer.title).toBe('Old draft');
    expect(newer.canSubmit).toBe(false);
    expect(newer.error).toBe('events.form.updateUnconfirmed');
    expect(form.updateEvent).not.toHaveBeenCalled();
  });
  it('keeps existing end-before-start and refused-save behavior', async () => {
    const form = mount();
    form.render().change('ends', '2030-09-12T10:25');
    expect(form.render().error).toBe('events.form.endsBeforeStart');
    await form.render().submit();
    expect(form.updateEvent).not.toHaveBeenCalled();
    form.updateEvent.mockResolvedValueOnce({ ok: false, error: 'Event change refused' });
    form.render().change('ends', '2030-09-12T14:00');
    await form.render().submit();
    expect(form.render().error).toBe('Event change refused');
    expect(form.navigate).not.toHaveBeenCalled();
  });
});
