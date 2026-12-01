import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';
import type { EventView } from '@/lib/types';

type Form = typeof import('./EditEventForm').EditEventForm;
type Patch = Parameters<typeof import('../../../events/event-actions').updateEvent>[1];
type Props = {
  children?: ReactNode;
  id?: string;
  role?: string;
  value?: string;
  disabled?: boolean;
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
const load = compileFunction(output, ['exports', 'require']) as (
  module: { EditEventForm: Form },
  dependency: (specifier: string) => unknown,
) => void;

function elements(node: ReactNode): ReactElement<Props>[] {
  if (!isValidElement<Props>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(elements)];
}

function mount() {
  const hooks: unknown[] = [];
  const effects: (() => void)[] = [];
  let index = 0;
  let pending: Promise<void> | undefined;
  const push = vi.fn();
  const refresh = vi.fn();
  const updateEvent = vi.fn<
    (id: string, changes: Patch) => Promise<{ ok: boolean; error?: string }>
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
      useTransition: () => [
        Boolean(pending),
        (action: () => Promise<void>) => {
          pending = action().finally(() => {
            pending = undefined;
          });
        },
      ],
    },
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/navigation': { useRouter: () => ({ push, refresh }) },
    '@/lib/events': { visibilityLabel: () => '', visibilityExplanation: () => '' },
    '@/i18n/client': { useT: () => (key: string) => key },
    '../../../events/event-actions': { updateEvent },
  };
  const compiled = {} as { EditEventForm: Form };
  load(compiled, (key) => {
    if (!(key in dependencies)) throw Error(`Unexpected dependency: ${key}`);
    return dependencies[key];
  });
  function render() {
    index = 0;
    let nodes = elements(compiled.EditEventForm({ event }));
    if (effects.length > 0) {
      effects.splice(0).forEach((run) => run());
      index = 0;
      nodes = elements(compiled.EditEventForm({ event }));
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
      canSubmit: submit?.props.disabled === false,
      async submit() {
        if (!form?.onSubmit) throw Error('Missing form');
        form.onSubmit({ preventDefault: vi.fn() });
        await pending;
      },
    };
  }
  return { render, updateEvent, push, refresh };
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
    expect(form.push).not.toHaveBeenCalled();

    editing.change('starts', '2030-09-12T12:10');
    const repaired = form.render();
    expect(repaired.canSubmit).toBe(true);
    await repaired.submit();
    expect(form.updateEvent).toHaveBeenCalledExactlyOnceWith('fixture-event', {
      title: 'Retained title draft',
      startsAt: new Date('2030-09-12T12:10').toISOString(),
      endsAt: new Date('2030-09-12T13:00').toISOString(),
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    });
    expect(form.push).toHaveBeenCalledExactlyOnceWith('/e/fixture-event');
    expect(form.refresh).toHaveBeenCalledOnce();
  });

  it('does not serialize an invalid nonempty start or end', async () => {
    for (const field of ['starts', 'ends'] as const) {
      const form = mount();
      form.render().change(field, 'not-a-local-date');
      const editing = form.render();
      expect(editing.canSubmit).toBe(false);
      await editing.submit();
      expect(form.updateEvent).not.toHaveBeenCalled();
      expect(form.push).not.toHaveBeenCalled();
    }
  });

  it('does not rewrite an untouched time while saving a title', async () => {
    const form = mount();
    form.render().change('title', 'A different title');
    await form.render().submit();
    expect(form.updateEvent).toHaveBeenCalledExactlyOnceWith('fixture-event', {
      title: 'A different title',
    });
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
    expect(form.push).not.toHaveBeenCalled();
  });
});
