import { startHomeRecheck } from './composer/home-recheck';
import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import type { ReactElement } from 'react';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import type { ActionResult } from './actions';

const origin = 'https://fixture.test/feed?tab=following';
const output = ts.transpileModule(
  readFileSync(new URL('./Composer.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'Composer.tsx',
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;

type Composer = typeof import('./Composer').Composer;
type Effect = { dependencies: unknown[] };
type Props = {
  onSubmit: (event: { preventDefault: () => void }) => void;
  onChangeCapture?: (event: { target: unknown }) => void;
  onClickCapture?: (event: { target: unknown }) => void;
  onKeyDownCapture?: (event: { target: unknown; key: string }) => void;
};

function fixture() {
  const location = { href: origin };
  let online = true;
  let state: ActionResult = { ok: true };
  let items = [{ localId: 'fixture-local' }];
  let cursor = 0;
  const slots: unknown[] = [];
  const effects = new Map<number, Effect>();
  const queued: (() => void)[] = [];
  const order: string[] = [];
  const storage = { getItem: () => '', removeItem: vi.fn(), setItem: vi.fn() };
  const track = vi.fn();
  const clear = vi.fn(() => {
    order.push('clear');
  });
  const refresh = vi.fn(() => {
    order.push('feed');
  });
  class Element {
    constructor(private readonly isDraftField = false) {}
    closest() {
      return null;
    }
    matches() {
      return this.isDraftField;
    }
  }
  const empty = () => null;
  const deps: Record<string, unknown> = {
    './composer/home-recheck': { startHomeRecheck },
    react: {
      useState: (initial: unknown) => {
        const i = cursor++;
        if (!(i in slots)) slots[i] = initial;
        return [
          slots[i],
          (value: unknown) => {
            slots[i] =
              typeof value === 'function'
                ? (value as (previous: unknown) => unknown)(slots[i])
                : value;
          },
        ];
      },
      useActionState: () => [state, vi.fn()],
      useCallback: (callback: () => void) => {
        const i = cursor++;
        if (!(i in slots)) slots[i] = callback;
        return slots[i];
      },
      useRef: (initial: unknown) => {
        const i = cursor++;
        if (!(i in slots)) slots[i] = { current: initial };
        return slots[i];
      },
      useId: () => 'fixture-id',
      useEffect: (run: () => void, dependencies: unknown[]) => {
        const i = cursor++;
        const previous = effects.get(i);
        if (
          previous &&
          dependencies.every((value, ix) => Object.is(value, previous.dependencies[ix]))
        )
          return;
        effects.set(i, { dependencies });
        queued.push(run);
      },
    },
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'react-dom': { useFormStatus: () => ({ pending: false }) },
    'next/link': { default: empty },
    'next/navigation': { useRouter: () => ({ refresh }) },
    './composer/ComposerExtras': { ComposerExtras: empty },
    './actions': {},
    './AttachmentTray': { AttachmentTray: empty },
    './useAttachments': {
      useAttachments: () => ({
        clear,
        items,
        ready: [{ localId: 'fixture-local', assetId: 'fixture-asset', alt: '' }],
      }),
    },
    '@/lib/upload-client': { ACCEPTED_IMAGE_TYPES: [], ACCEPTED_VIDEO_TYPES: [] },
    '@/i18n/client': { useT: () => (key: string) => key },
    './composer/PollEditor': { PollEditor: empty },
    './composer/CustomAudiencePicker': { CustomAudiencePicker: empty },
    './composer/GifPicker': { GifPicker: empty },
    './composer/useTokenAutocomplete': { useTokenAutocomplete: () => ({ open: false }) },
    '../_ui/SuggestionList': { SuggestionList: empty },
    '../_analytics/AnalyticsProvider': { useAnalytics: () => ({ track }) },
    '../_connectivity/ConnectivityProvider': { useConnectivity: () => ({ online }) },
  };
  const exports = {} as { Composer: Composer };
  const load = compileFunction(output, [
    'exports',
    'require',
    'window',
    'sessionStorage',
    'Element',
  ]) as (
    exports: { Composer: Composer },
    find: (name: string) => unknown,
    browser: { location: typeof location },
    sessionStorage: typeof storage,
    element: typeof Element,
  ) => void;
  load(
    exports,
    (name) => {
      if (!(name in deps)) throw Error(`Unexpected fixture dependency: ${name}`);
      return deps[name];
    },
    { location },
    storage,
    Element,
  );

  function render() {
    cursor = 0;
    const tree = exports.Composer({}) as ReactElement<Props>;
    for (const run of queued.splice(0)) run();
    return tree.props;
  }
  function submit() {
    const preventDefault = vi.fn();
    render().onSubmit({ preventDefault });
    return preventDefault;
  }
  return {
    submit,
    move: () => {
      location.href = origin + '&before=fixture';
    },
    skipToMain: () => {
      location.href = origin + '#main';
    },
    offline: () => {
      online = false;
    },
    online: () => {
      online = true;
    },
    edit: () => {
      render().onChangeCapture?.({ target: new Element(true) });
    },
    focusAndTab: () => {
      const form = render();
      form.onClickCapture?.({ target: new Element() });
      form.onKeyDownCapture?.({ target: new Element(), key: 'Tab' });
    },
    addPhoto: () => {
      items = [...items, { localId: 'new-fixture-photo' }];
      render();
    },
    reply: (result: ActionResult) => {
      state = result;
      render();
    },
    render,
    order,
    clear,
    refresh,
    track,
  };
}

it('settles an acknowledged immediate photo-only draft before the unrelated feed refresh', () => {
  const composer = fixture();
  expect(composer.submit()).not.toHaveBeenCalled();
  expect(composer.submit()).toHaveBeenCalledOnce();
  expect(composer.order).toEqual([]);
  composer.reply({ ok: true });
  composer.render();
  expect(composer.order).toEqual(['clear', 'feed']);
  expect(composer.track).toHaveBeenCalledExactlyOnceWith('post_created', {
    audience: 'FOLLOWERS',
    bodyLength: 0,
    mediaCount: 1,
    kind: 'IMAGE',
  });
});

it.each(['newer draft', 'other view', 'edited offline draft', 'new offline attachment'] as const)(
  'preserves %s when the earlier receipt arrives',
  (which) => {
    const composer = fixture();
    composer.submit();
    if (which === 'newer draft') composer.edit();
    if (which === 'other view') composer.move();
    if (which === 'edited offline draft') {
      composer.offline();
      composer.edit();
    }
    if (which === 'new offline attachment') {
      composer.offline();
      composer.addPhoto();
    }
    composer.reply({ ok: true });
    composer.online();
    composer.render();
    expect(composer.clear).not.toHaveBeenCalled();
    expect(composer.refresh).toHaveBeenCalledTimes(which === 'newer draft' ? 1 : 0);
  },
);

it('clears an unchanged committed draft offline so reconnect cannot offer it for a duplicate', () => {
  const composer = fixture();
  composer.submit();
  composer.offline();
  composer.reply({ ok: true });
  expect(composer.order).toEqual(['clear']);
  composer.online();
  composer.render();
  expect(composer.order).toEqual(['clear']);
});

it('treats focus and Tab as navigation, not edits that can retain an already-committed draft', () => {
  const composer = fixture();
  composer.submit();
  composer.focusAndTab();
  composer.reply({ ok: true });
  expect(composer.order).toEqual(['clear', 'feed']);
});

it('settles an acknowledged draft after the keyboard skip link changes only the fragment', () => {
  const composer = fixture();
  composer.submit();
  composer.skipToMain();
  composer.reply({ ok: true });
  composer.render();
  expect(composer.order).toEqual(['clear', 'feed']);
  expect(composer.track).toHaveBeenCalledOnce();
});

it('keeps a newer draft after the skip link without suppressing the acknowledged refresh', () => {
  const composer = fixture();
  composer.submit();
  composer.skipToMain();
  composer.edit();
  composer.reply({ ok: true });
  expect(composer.order).toEqual(['feed']);
  expect(composer.track).toHaveBeenCalledOnce();
});

it('still settles a positive warning, not a second publish', () => {
  const composer = fixture();
  composer.submit();
  composer.reply({ ok: true, code: 'ALT_TEXT_NOT_SAVED', error: 'Fixture warning' });
  composer.render();
  expect(composer.order).toEqual(['clear', 'feed']);
});
it('does not refresh a scheduled or refused submission, nor re-handle a stable result', () => {
  const composer = fixture();
  composer.submit();
  composer.reply({ ok: false });
  expect(composer.order).toEqual([]);
  expect(composer.submit()).not.toHaveBeenCalled();
  composer.reply({ ok: true, code: 'SCHEDULED' });
  composer.render();
  expect(composer.order).toEqual(['clear']);
  expect(composer.track).not.toHaveBeenCalled();
});
