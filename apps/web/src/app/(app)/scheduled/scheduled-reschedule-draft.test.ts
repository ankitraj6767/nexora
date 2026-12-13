import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';
import { scheduledStatusHref } from './status-path';

type Component = typeof import('./ScheduledPostActions').ScheduledPostActions;
type Result = { ok: boolean; error?: string };
type Props = {
  children?: ReactNode;
  disabled?: boolean;
  role?: string;
  type?: string;
  value?: string;
  onClick?: () => void;
  onChange?: (event: { target: { value: string } }) => void;
  onSubmit?: (event: { preventDefault: () => void }) => void;
};
const initial = new Date('2030-09-12T11:25:37').toISOString();
const updated = new Date('2030-09-13T12:26:15').toISOString();
const abandoned = '2030-09-14T13:27';

const output = ts.transpileModule(
  readFileSync(new URL('./ScheduledPostActions.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'ScheduledPostActions.tsx',
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
const load = compileFunction(output, ['exports', 'require']) as (
  exports: { ScheduledPostActions: Component },
  dependency: (specifier: string) => unknown,
) => void;

function elements(node: ReactNode): ReactElement<Props>[] {
  if (!isValidElement<Props>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(elements)];
}

function mount() {
  const slots: unknown[] = [];
  let hook = 0;
  let stateChanged = false;
  let pending: Promise<void> | undefined;
  const refresh = vi.fn();
  const reschedulePost = vi.fn<(id: string, when: string) => Promise<Result>>(() =>
    Promise.resolve({ ok: true }),
  );
  const publishScheduledNow = vi.fn<(id: string) => Promise<Result>>(() =>
    Promise.resolve({ ok: true }),
  );
  const deleteScheduledPost = vi.fn<(id: string) => Promise<Result>>(() =>
    Promise.resolve({ ok: true }),
  );

  const dep: Record<string, unknown> = {
    react: {
      useId: () => 'fixture-field',
      useEffect: () => undefined,
      useRef: (value: unknown) => ({ current: value }),
      useState: (input: unknown) => {
        const at = hook++;
        if (!(at in slots))
          slots[at] = typeof input === 'function' ? (input as () => unknown)() : input;
        return [
          slots[at],
          (value: unknown) => {
            const next =
              typeof value === 'function'
                ? (value as (prior: unknown) => unknown)(slots[at])
                : value;
            if (Object.is(slots[at], next)) return;
            stateChanged = true;
            slots[at] = next;
          },
        ];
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
    'next/link': { default: 'a' },
    './status-path': { scheduledStatusHref },
    'next/navigation': { useRouter: () => ({ refresh }) },
    '@/lib/format': { absoluteTime: (value: string) => value },
    '@/i18n/client': { useLocale: () => ({ t: (key: string) => key, formatLocale: 'en' }) },
    '@/app/_post/post-actions': { deleteScheduledPost, publishScheduledNow, reschedulePost },
  };
  const compiled = {} as { ScheduledPostActions: Component };
  load(compiled, (key) => {
    if (!(key in dep)) throw new Error(`Unexpected dependency: ${key}`);
    return dep[key];
  });

  return {
    reschedulePost,
    publishScheduledNow,
    deleteScheduledPost,
    refresh,
    render(scheduledFor = initial) {
      let nodes: ReactElement<Props>[] = [];
      for (let pass = 0; pass < 3; pass++) {
        hook = 0;
        stateChanged = false;
        nodes = elements(compiled.ScheduledPostActions({ postId: 'fixture-post', scheduledFor }));
        if (!stateChanged) break;
      }
      if (stateChanged) throw new Error('Unstable schedule form render');
      const input = nodes.find(({ props }) => props.type === 'datetime-local')?.props;
      const form = nodes.find(({ type }) => type === 'form')?.props;
      const submit = nodes.find(({ props }) => props.type === 'submit')?.props;
      return {
        date: input?.value,
        canSave: submit?.disabled === false,
        error: nodes.find(({ props }) => props.role === 'alert')?.props.children,
        edit: (date: string) => input?.onChange?.({ target: { value: date } }),
        click(name: string) {
          const button = nodes.find(
            ({ type, props }) => type === 'button' && props.children === name,
          );
          if (!button?.props.onClick || button.props.disabled)
            throw new Error(`Cannot click ${name}`);
          button.props.onClick();
        },
        async submit() {
          if (!form?.onSubmit) throw new Error('No schedule form');
          form.onSubmit({ preventDefault: vi.fn() });
          await pending;
        },
        async settle() {
          await pending;
        },
      };
    },
  };
}

describe('scheduled post rescheduling requires a deliberate current date', () => {
  it('cancelling and reopening discards an abandoned date', () => {
    const schedule = mount();
    schedule.render().click('scheduled.reschedule');
    expect(schedule.render().date).toBe('2030-09-12T11:25');
    schedule.render().edit(abandoned);
    expect(schedule.render().date).toBe(abandoned);
    schedule.render().click('common.cancel');
    schedule.render().click('scheduled.reschedule');
    expect(schedule.render().date).toBe('2030-09-12T11:25');
    expect(schedule.render().canSave).toBe(false);
    expect(schedule.reschedulePost).not.toHaveBeenCalled();
  });

  it('reopens from the latest confirmed date when props refresh while closed', () => {
    const schedule = mount();
    schedule.render();
    schedule.render(updated).click('scheduled.reschedule');
    expect(schedule.render(updated).date).toBe('2030-09-13T12:26');
    expect(schedule.render(updated).canSave).toBe(false);
    expect(schedule.reschedulePost).not.toHaveBeenCalled();
  });

  it('does not submit the rendered current time or truncate existing seconds on Enter', async () => {
    const schedule = mount();
    schedule.render().click('scheduled.reschedule');
    const current = schedule.render();
    await current.submit();
    expect(current.canSave).toBe(false);
    expect(schedule.reschedulePost).not.toHaveBeenCalled();
    expect(schedule.refresh).not.toHaveBeenCalled();
  });

  it('updates an untouched open control from new props but does not overwrite an explicit draft', () => {
    const schedule = mount();
    schedule.render().click('scheduled.reschedule');
    expect(schedule.render(updated).date).toBe('2030-09-13T12:26');
    schedule.render(updated).edit(abandoned);
    expect(schedule.render().date).toBe(abandoned);
    expect(schedule.render().canSave).toBe(true);
  });

  it('does not resurrect an old date after the canonical projection converges', () => {
    const schedule = mount();
    schedule.render().click('scheduled.reschedule');
    schedule.render().edit(abandoned);
    expect(schedule.render(new Date(abandoned).toISOString()).canSave).toBe(false);
    const latest = schedule.render(updated);
    expect(latest.date).toBe('2030-09-13T12:26');
    expect(latest.canSave).toBe(false);
    expect(schedule.reschedulePost).not.toHaveBeenCalled();
  });

  it('keeps a refused draft and its error, and still allows an explicit retry of that exact date', async () => {
    const schedule = mount();
    schedule.reschedulePost.mockResolvedValueOnce({ ok: false, error: 'Time refused' });
    schedule.render().click('scheduled.reschedule');
    schedule.render().edit(abandoned);
    await schedule.render().submit();
    const refusal = schedule.render();
    expect(refusal.date).toBe(abandoned);
    expect(refusal.error).toBe('Time refused');
    expect(schedule.refresh).not.toHaveBeenCalled();
    await refusal.submit();
    expect(schedule.reschedulePost).toHaveBeenCalledTimes(2);
    expect(schedule.reschedulePost).toHaveBeenLastCalledWith(
      'fixture-post',
      new Date(abandoned).toISOString(),
    );
    expect(schedule.refresh).toHaveBeenCalledOnce();
  });

  it('retains existing publish and explicitly confirmed delete actions', async () => {
    const schedule = mount();
    schedule.render().click('scheduled.publishNow');
    await schedule.render().settle();
    expect(schedule.publishScheduledNow).toHaveBeenCalledExactlyOnceWith('fixture-post');
    schedule.render().click('scheduled.delete');
    expect(schedule.deleteScheduledPost).not.toHaveBeenCalled();
    schedule.render().click('scheduled.delete');
    await schedule.render().settle();
    expect(schedule.deleteScheduledPost).toHaveBeenCalledExactlyOnceWith('fixture-post');
    expect(schedule.reschedulePost).not.toHaveBeenCalled();
  });
});
