import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '@/lib/api';
import { readNotificationPreferences } from './notification-read';
import { verifyCurrentStepUpScope } from '../security/step-up-actions';
import {
  sameChannels,
  quietHours,
  sameQuiet,
  previewMode,
  deliveryMatches,
} from './notification-view';
vi.mock('./notification-read', () => ({ readNotificationPreferences: vi.fn() }));
vi.mock('../security/step-up-actions', () => ({ verifyCurrentStepUpScope: vi.fn() }));
import {
  setCategoryChannels,
  setNotificationDelivery,
  type CategoryPreference,
  type NotificationPreferencesView,
} from './notification-actions';

const { mockTransport } = vi.hoisted(() => ({
  mockTransport:
    vi.fn<
      (
        path: string,
        options?: { onHeaders?: (headers: Headers) => void },
      ) => Promise<NotificationPreferencesView>
    >(),
}));
vi.mock('@/lib/api', () => ({
  api: vi.fn(async (path: string, options?: { onHeaders?: (headers: Headers) => void }) => {
    const body = await mockTransport(path, options);
    vi.mocked(readNotificationPreferences).mockResolvedValue(body);
    options?.onHeaders?.(new Headers({ 'content-type': 'application/json' }));
    return body;
  }),
  ApiError: class extends Error {},
}));

type Component = typeof import('./PreferencesForm').PreferencesForm;
type Channel = 'InApp' | 'Push' | 'Email';
type Props = {
  children?: ReactNode;
  'aria-label'?: string;
  role?: string;
  checked?: boolean;
  disabled?: boolean;
  onChange?: () => void;
};
const row = (category: string, fields: Partial<CategoryPreference> = {}): CategoryPreference => ({
  category,
  inApp: true,
  push: true,
  email: true,
  ...fields,
});
const projection = (
  categories: CategoryPreference[],
  channels: Partial<Pick<NotificationPreferencesView, 'pushAvailable' | 'emailAvailable'>> = {},
): NotificationPreferencesView => ({
  categories,
  previewMode: 'SENDER_ONLY',
  customised: true,
  pushAvailable: true,
  emailAvailable: true,
  ...channels,
});
const initial = projection([row('FOLLOW'), row('MESSAGE')]);

function elements(node: ReactNode): ReactElement<Props>[] {
  if (!isValidElement<Props>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(elements)];
}

const output = ts.transpileModule(
  readFileSync(new URL('./PreferencesForm.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'PreferencesForm.tsx',
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
const load = compileFunction(output, ['exports', 'require']) as (
  exports: { PreferencesForm: Component },
  dependency: (id: string) => unknown,
) => void;

function mount(deferMount = false) {
  const slots: unknown[] = [];
  let hook = 0;
  let pending: Promise<void> | undefined;
  let hydrate: (() => (() => void) | undefined) | undefined;
  let cleanup: (() => void) | undefined;
  const dep: Record<string, unknown> = {
    react: {
      useState: (initialState: unknown) => {
        const at = hook++;
        if (!(at in slots))
          slots[at] =
            typeof initialState === 'function' ? (initialState as () => unknown)() : initialState;
        return [
          slots[at],
          (value: unknown) => {
            slots[at] =
              typeof value === 'function'
                ? (value as (prior: unknown) => unknown)(slots[at])
                : value;
          },
        ];
      },
      useRef: (initialState: unknown) => {
        const at = hook++;
        if (!(at in slots)) slots[at] = { current: initialState };
        return slots[at];
      },
      useEffect: (fn: () => (() => void) | undefined) => {
        if (deferMount) hydrate ??= fn;
        else cleanup ??= fn();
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
    './notification-actions': { setCategoryChannels, setNotificationDelivery },
    '../security/step-up-actions': { verifyCurrentStepUpScope },
    './notification-view': { sameChannels, quietHours, sameQuiet, previewMode, deliveryMatches },
    '@/i18n/client': {
      useT: () => (key: string, vars?: { label: string; channel?: string }) =>
        vars ? [key, vars.label, vars.channel].filter(Boolean).join(':') : key,
    },
  };
  const compiled = {} as { PreferencesForm: Component };
  load(compiled, (name) => {
    if (!(name in dep)) throw Error(`Unexpected dependency: ${name}`);
    return dep[name];
  });
  function render() {
    hook = 0;
    let nodes = elements(
      compiled.PreferencesForm({ initial, userId: 'fixture-owner', binding: 'fixture-binding' }),
    );
    if (!deferMount) {
      hook = 0;
      nodes = elements(
        compiled.PreferencesForm({ initial, userId: 'fixture-owner', binding: 'fixture-binding' }),
      );
    }
    return {
      error: nodes.find(({ props }) => props.role === 'alert')?.props.children,
      line: (text: string) => nodes.some(({ props }) => props.children === text),
      selectDisabled: () =>
        nodes.filter(({ type }) => type === 'select').map(({ props }) => props.disabled),
      channel(category: string, channel: Channel) {
        const label = `notificationPrefs.cellLabel:notificationPrefs.category.${category}:notificationPrefs.channel${channel}`;
        const match = nodes.find(({ props }) => props['aria-label'] === label)?.props;
        if (!match?.onChange) throw Error(`Missing checkbox ${label}`);
        const change = match.onChange;
        return {
          checked: match.checked,
          disabled: match.disabled,
          change,
          async choose() {
            if (match.disabled) throw Error('Cannot update a disabled channel');
            change();
            await pending;
          },
        };
      },
    };
  }
  return {
    render,
    getPending: () => pending,
    hydrate: () => {
      cleanup ??= hydrate?.();
    },
    detach: () => cleanup?.(),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockTransport.mockReset();
  vi.mocked(readNotificationPreferences).mockResolvedValue(initial);
  vi.mocked(verifyCurrentStepUpScope).mockResolvedValue({ ok: true });
});

it('SSR disables native categories and delivery selectors until the owning client mounts', async () => {
  const form = mount(true);
  const ssr = form.render();
  expect(ssr.channel('FOLLOW', 'Email').disabled).toBe(true);
  expect(ssr.selectDisabled()).toEqual([true, true, true]);
  ssr.channel('FOLLOW', 'Email').change();
  expect(api).not.toHaveBeenCalled();
  form.hydrate();
  mockTransport.mockResolvedValueOnce(
    projection([row('FOLLOW', { email: false }), row('MESSAGE')]),
  );
  const current = form.render();
  expect(current.channel('FOLLOW', 'Email').disabled).toBe(false);
  expect(current.selectDisabled()).toEqual([false, false, false]);
  await current.channel('FOLLOW', 'Email').choose();
  expect(api).toHaveBeenCalledTimes(1);
  expect(form.render().channel('FOLLOW', 'Email').checked).toBe(false);
});

describe('notification settings use confirmed server readback', () => {
  it('learns an existing opt-out returned for another row and does not re-enable it in the next save', async () => {
    const form = mount();
    mockTransport
      .mockResolvedValueOnce(
        projection([row('FOLLOW', { email: false }), row('MESSAGE', { email: false })]),
      )
      .mockResolvedValueOnce(
        projection([
          row('FOLLOW', { email: false }),
          row('MESSAGE', { inApp: false, email: false }),
        ]),
      );
    await form.render().channel('FOLLOW', 'Email').choose();
    const latest = form.render();
    await latest.channel('MESSAGE', 'InApp').choose();
    expect(api).toHaveBeenNthCalledWith(2, '/api/v1/users/me/notification-preferences', {
      method: 'PATCH',
      expectedStatus: 200,
      noRetry: true,
      rejectRedirect: true,
      onHeaders: expect.any(Function) as unknown,
      boundedJsonBytes: 65536,
      body: { categories: { MESSAGE: ['PUSH'] } },
    });
    expect(latest.channel('MESSAGE', 'Email').checked).toBe(false);
    expect(form.render().channel('FOLLOW', 'Email').checked).toBe(false);
  });

  it('does not label an unconfirmed change saved when the returned row is different', async () => {
    const form = mount();
    mockTransport.mockResolvedValueOnce(initial);
    await form.render().channel('FOLLOW', 'Email').choose();
    const latest = form.render();
    expect(latest.channel('FOLLOW', 'Email').checked).toBe(true);
    expect(latest.line('notificationPrefs.savedOne:notificationPrefs.category.FOLLOW')).toBe(false);
    expect(latest.error).toBe('notificationPrefs.saveUnconfirmed');
    expect(latest.channel('FOLLOW', 'Email').disabled).toBe(true);
  });

  it('keeps the last known preference and gives an unconfirmed message when a success has no matching row', async () => {
    const form = mount();
    mockTransport.mockResolvedValueOnce(projection([row('MESSAGE')]));
    await form.render().channel('FOLLOW', 'Email').choose();
    const latest = form.render();
    expect(latest.channel('FOLLOW', 'Email').checked).toBe(true);
    expect(latest.error).toBe('notificationPrefs.saveUnconfirmed');
    expect(latest.channel('FOLLOW', 'Email').disabled).toBe(true);
    expect(api).toHaveBeenCalledTimes(1);
  });

  it('keeps all last known rows when only the updated category comes back', async () => {
    const form = mount();
    mockTransport.mockResolvedValueOnce(projection([row('FOLLOW', { email: false })]));
    await form.render().channel('FOLLOW', 'Email').choose();
    const latest = form.render();
    expect(latest.channel('FOLLOW', 'Email').checked).toBe(true);
    expect(latest.channel('MESSAGE', 'Email').checked).toBe(true);
    expect(latest.error).toBe('notificationPrefs.saveUnconfirmed');
    expect(latest.channel('FOLLOW', 'Email').disabled).toBe(true);
    expect(api).toHaveBeenCalledTimes(1);
  });

  it('preserves actual provider availability from the returned view without adding writes', async () => {
    const form = mount();
    mockTransport.mockResolvedValueOnce(
      projection([row('FOLLOW', { email: false }), row('MESSAGE')], { emailAvailable: false }),
    );
    await form.render().channel('FOLLOW', 'Email').choose();
    const latest = form.render();
    expect(latest.channel('MESSAGE', 'Email').disabled).toBe(true);
    expect(latest.channel('MESSAGE', 'Push').disabled).toBe(false);
    expect(latest.line('notificationPrefs.noEmail')).toBe(true);
    expect(api).toHaveBeenCalledTimes(1);
  });

  it('serializes changes if two controls dispatch before the pending UI is painted', async () => {
    const form = mount();
    let finish!: (view: NotificationPreferencesView) => void;
    mockTransport
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finish = resolve;
        }),
      )
      .mockResolvedValueOnce(initial);
    const mounted = form.render();
    mounted.channel('FOLLOW', 'Email').change();
    mounted.channel('MESSAGE', 'Push').change();
    finish(projection([row('FOLLOW', { email: false }), row('MESSAGE')]));
    await form.getPending();
    expect(api).toHaveBeenCalledExactlyOnceWith('/api/v1/users/me/notification-preferences', {
      method: 'PATCH',
      expectedStatus: 200,
      noRetry: true,
      rejectRedirect: true,
      onHeaders: expect.any(Function) as unknown,
      boundedJsonBytes: 65536,
      body: { categories: { FOLLOW: ['IN_APP', 'PUSH'] } },
    });
  });

  it('still rolls back a refused existing action without silently retrying', async () => {
    const form = mount();
    mockTransport.mockRejectedValueOnce(new Error('Synthetic failure'));
    await form.render().channel('FOLLOW', 'Email').choose();
    const refused = form.render();
    expect(refused.channel('FOLLOW', 'Email').checked).toBe(true);
    expect(refused.error).toBe('notificationPrefs.saveUnconfirmed');
    expect(refused.channel('FOLLOW', 'Email').disabled).toBe(true);
    expect(refused.line('notificationPrefs.savedOne:notificationPrefs.category.FOLLOW')).toBe(
      false,
    );
    expect(api).toHaveBeenCalledTimes(1);
  });
});

it('retires late acknowledgements when the owner changes after dispatch', async () => {
  const form = mount();
  vi.mocked(verifyCurrentStepUpScope)
    .mockResolvedValueOnce({ ok: true })
    .mockResolvedValueOnce({ ok: false });
  mockTransport.mockResolvedValueOnce(
    projection([row('FOLLOW', { email: false }), row('MESSAGE')]),
  );
  await form.render().channel('FOLLOW', 'Email').choose();
  const latest = form.render();
  expect(latest.error).toBe('notificationPrefs.saveUnconfirmed');
  expect(latest.channel('FOLLOW', 'Email').checked).toBe(true);
  expect(latest.channel('FOLLOW', 'Email').disabled).toBe(true);
  expect(api).toHaveBeenCalledOnce();
});

it('retires the mounted projection if the owning component detaches before its exact receipt', async () => {
  const form = mount();
  let finish!: (view: NotificationPreferencesView) => void;
  mockTransport.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  form.render().channel('FOLLOW', 'Email').change();
  form.detach();
  finish(projection([row('FOLLOW', { email: false }), row('MESSAGE')]));
  await form.getPending();
  const latest = form.render();
  expect(latest.channel('FOLLOW', 'Email').checked).toBe(true);
  expect(latest.line('notificationPrefs.savedOne:notificationPrefs.category.FOLLOW')).toBe(false);
  expect(api).toHaveBeenCalledOnce();
});
