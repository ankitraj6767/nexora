import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, api } from '@/lib/api';
import { createPost, type ComposerState } from './actions';
import * as scheduleCopy from './schedule-copy';
import * as storageHelpers from './draft-storage';
import * as previewHelpers from './draft-preview';
import * as placeHelpers from './place-draft';
import * as privacyHelpers from './post-privacy';
import * as pollHelpers from './poll-draft';
import type { OwnedMediaChoice } from './owned-media';

vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

type Component = typeof import('./Composer').Composer;
type Ref = ((native: NativeForm | null) => (() => void) | void) | { current: NativeForm | null };
const POST_ID = '00000000-0000-4000-8000-000000000001';
const ACCOUNT_ID = '00000000-0000-4000-8000-000000000002';
const PAGE_ID = '00000000-0000-4000-8000-000000000003';
const PROFILE = { isSelf: true, userId: ACCOUNT_ID };
const personalReceipt = (body: string, audience: string) => ({
  id: POST_ID,
  state: 'PUBLISHED',
  isOwn: true,
  authorId: ACCOUNT_ID,
  body,
  audience,
});
const pageReceipt = (body: string) => ({
  id: POST_ID,
  state: 'PUBLISHED',
  isOwn: true,
  authorPage: { pageId: PAGE_ID },
  body,
  audience: 'PUBLIC',
});

type Props = {
  children?: ReactNode;
  id?: string;
  type?: string;
  disabled?: boolean;
  checked?: boolean;
  'aria-controls'?: string;
  onClick?: () => void;
  name?: string;
  defaultValue?: string;
  value?: string;
  ref?: Ref;
  role?: string;
  action?: (data: FormData) => Promise<void>;
  onSubmit?: (event: { preventDefault: () => void }) => void;
  onChange?: (event: { target: { value: string; checked?: boolean } }) => void;
};

class NativeForm extends EventTarget {
  audience?: string;
  defaultAudience?: string;
  reset() {
    // ReactDOM's action completion calls native form.reset(). A native listener can cancel it.
    if (this.dispatchEvent(new Event('reset', { cancelable: true }))) {
      this.audience = this.defaultAudience;
    }
  }
}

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
const load = compileFunction(output, ['exports', 'require']) as (
  exports: { Composer: Component },
  dependency: (specifier: string) => unknown,
) => void;

function elements(node: ReactNode): ReactElement<Props>[] {
  if (!isValidElement<Props>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(elements)];
}

function fixture(owner: string | null = ACCOUNT_ID, storage: Storage = tabStorage()) {
  const native = new NativeForm();
  const hooks: unknown[] = [];
  const effects: (() => void)[] = [];
  let at = 0;
  let state: ComposerState = {};
  let canSchedule = false;
  let mounted = false;
  let hadAudience = false;
  let cleanup: (() => void) | undefined;
  const dependencies: Record<string, unknown> = {
    react: {
      useActionState: (action: typeof createPost) => [
        state,
        async (data: FormData) => {
          state = await action(state, data);
        },
        false,
      ],
      useState: (initial: unknown) => {
        const slot = at++;
        if (!(slot in hooks)) hooks[slot] = initial;
        return [
          hooks[slot],
          (value: unknown) => {
            hooks[slot] = value;
          },
        ];
      },
      useRef: (current: unknown) => {
        const slot = at++;
        if (!(slot in hooks)) hooks[slot] = { current };
        return hooks[slot];
      },
      useCallback: (callback: unknown) => callback,
      useEffect: (fn: () => void, next: unknown[]) => {
        const slot = at++;
        const prior = hooks[slot] as unknown[] | undefined;
        if (prior && next.every((value, index) => Object.is(value, prior[index]))) return;
        hooks[slot] = next;
        effects.push(fn);
      },
    },
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': 'a',
    './actions': { createPost },
    './OwnedMediaPicker': { OwnedMediaPicker: 'fixture-media-picker' },
    './schedule-copy': scheduleCopy,
    './poll-draft': pollHelpers,
    './post-privacy': privacyHelpers,
    './place-draft': placeHelpers,
    './draft-preview': previewHelpers,
    './draft-storage': { ...storageHelpers, tabDraftStorage: () => storage ?? null },
    './useComposerSuggestions': {
      useComposerSuggestions: () => ({
        open: false,
        items: [],
        active: 0,
        input: () => undefined,
        onKeyDown: () => undefined,
        close: () => undefined,
        startComposition: () => undefined,
        endComposition: () => undefined,
      }),
    },
  };
  const compiled = {} as { Composer: Component };
  load(compiled, (key) => {
    if (!(key in dependencies)) throw new Error(`Unexpected dependency: ${key}`);
    return dependencies[key];
  });

  function render(replayAfterEffects = true) {
    at = 0;
    const nodes = elements(
      compiled.Composer({
        maxChars: 500,
        draftOwner: owner ?? undefined,
        maxMedia: 10,
        maxPollOptions: 6,
        canSchedule,
        pages: [{ name: 'Fixture page', pageId: PAGE_ID }],
      }),
    );
    const form = nodes.find(({ type }) => type === 'form')?.props;
    if (!form?.action) throw new Error('No normal form action');
    if (!mounted) {
      if (typeof form.ref === 'function') cleanup = form.ref(native) ?? undefined;
      else if (form.ref) form.ref.current = native;
      mounted = true;
    }
    const body = nodes.find(({ props }) => props.name === 'body')?.props;
    const author = nodes.find(({ props }) => props.name === 'authorPageId')?.props;
    const audience = nodes.find(({ props }) => props.name === 'audience')?.props;
    const picker = nodes.find(({ type }) => type === 'fixture-media-picker') as unknown as
      | ReactElement<{
          selected: readonly OwnedMediaChoice[];
          onChange: (choices: OwnedMediaChoice[]) => void;
        }>
      | undefined;
    native.defaultAudience = audience ? (audience.defaultValue ?? 'PUBLIC') : undefined;
    if (audience?.value !== undefined || !hadAudience || !audience) {
      native.audience = audience?.value ?? native.defaultAudience;
    }
    hadAudience = Boolean(audience);
    const afterCommit = effects.splice(0);
    afterCommit.forEach((fn) => fn());
    if (replayAfterEffects && afterCommit.length > 0) return render(false);
    const submit = form.action;
    const beginSubmit = () => {
      let prevented = false;
      form.onSubmit?.({
        preventDefault: () => {
          prevented = true;
        },
      });
      return !prevented;
    };
    return {
      beginSubmit,
      previewToggle: () =>
        nodes
          .find(
            ({ props }) =>
              props.children === 'Preview draft' || props.children === 'Close draft preview',
          )
          ?.props.onClick?.(),
      previewContent: nodes.find(({ props }) => props.id === 'composer-draft-preview'),
      place: nodes.find(({ props }) => props.name === 'postLocationName')?.props.value,
      enterPlace: (value: string) =>
        nodes
          .find(({ props }) => props.id === 'studio-place-label')
          ?.props.onChange?.({ target: { value } }),
      removePlace: () =>
        nodes.find(({ props }) => props.children === 'Remove place name')?.props.onClick?.(),
      privacy: nodes.find(({ props }) => props.name === 'postPrivacy')?.props.value,
      reply: (value: string) =>
        nodes
          .find(({ props }) => props.id === 'studio-reply-settings')
          ?.props.onChange?.({ target: { value } }),
      reshare: (checked: boolean) =>
        nodes
          .find(({ props }) => props.id === 'studio-allow-reshare')
          ?.props.onChange?.({ target: { value: '', checked } }),
      replyOptions: nodes.filter(({ type }) => type === 'option').map(({ props }) => props.value),
      poll: nodes.find(({ props }) => props.name === 'pollDraft')?.props.value,
      addPoll: () => nodes.find(({ props }) => props.children === 'Add poll')?.props.onClick?.(),
      removePoll: () =>
        nodes.find(({ props }) => props.children === 'Remove poll')?.props.onClick?.(),
      pollAddDisabled: nodes.find(({ props }) => props.children === 'Add poll')?.props.disabled,
      pollField: (id: string, value: string, checked?: boolean) =>
        nodes
          .find(({ props }) => props.id === id)
          ?.props.onChange?.({ target: { value, checked } }),
      discardSaved: () =>
        nodes.find(({ props }) => props.children === 'Discard saved draft')?.props.onClick?.(),
      removeRestoredMedia: () =>
        nodes
          .find(({ props }) => props.children === 'Remove restored media selections')
          ?.props.onClick?.(),
      selectedAuthor: author?.value,
      selectedWhen: nodes.find(({ props }) => props.id === 'composer-when')?.props.value,
      postBody: body?.value,
      selectedAudience: native.audience,
      selectedMedia: picker?.props.selected,
      pickMedia: (choices: OwnedMediaChoice[]) => picker?.props.onChange(choices),
      error: nodes.find(({ props }) => props.role === 'alert')?.props.children,
      status: nodes.find(({ props }) => props.role === 'status')?.props.children,
      submitDisabled: nodes.find(({ type, props }) => type === 'button' && props.type === 'submit')
        ?.props.disabled,
      acknowledgeReadback: () =>
        nodes
          .find(({ props }) => props.id === 'composer-readback-check')
          ?.props.onChange?.({ target: { value: '', checked: true } }),
      schedule: (checked: boolean) =>
        nodes
          .find(({ props }) => props['aria-controls'] === 'composer-schedule')
          ?.props.onChange?.({ target: { value: '', checked } }),
      when: (value: string) =>
        nodes
          .find(({ props }) => props.id === 'composer-when')
          ?.props.onChange?.({ target: { value } }),
      chooseNow: () =>
        nodes
          .find(({ props }) => props.children === 'Choose to publish now instead')
          ?.props.onClick?.(),
      enter: (value: string) => body?.onChange?.({ target: { value } }),
      choose: (value: string) => {
        if (!audience) throw new Error('No personal audience selector');
        native.audience = value;
        audience.onChange?.({ target: { value } });
      },
      author: (value: string) => author?.onChange?.({ target: { value } }),
      submit: async (force = false) => {
        if (!force && !beginSubmit()) return;
        const payload = new FormData();
        if (body?.value !== undefined) payload.set('body', body.value);
        if (author?.value) payload.set('authorPageId', author.value);
        if (native.audience) payload.set('audience', native.audience);
        for (const node of nodes) {
          if (
            node.type === 'input' &&
            node.props.type === 'hidden' &&
            node.props.name &&
            node.props.value !== undefined
          )
            payload.append(node.props.name, node.props.value);
        }
        await submit(payload);
        // Effects run after the native form reset in ReactDOM's mutation commit.
        native.reset();
      },
    };
  }

  return {
    render,
    native,
    setCanSchedule: (value: boolean) => {
      canSchedule = value;
    },
    unmount: () => cleanup?.(),
  };
}

beforeEach(() => vi.resetAllMocks());

describe('Studio contributor explicit personal post audience', () => {
  it('keeps a private draft private after a returned failure and on explicit retry', async () => {
    const form = fixture();
    vi.mocked(api)
      .mockResolvedValueOnce(PROFILE)
      .mockRejectedValueOnce(new ApiError(422, undefined, 'Synthetic validation refused the post'))
      .mockResolvedValueOnce(PROFILE)
      .mockResolvedValueOnce(personalReceipt('Local private draft', 'PRIVATE'));
    form.render().enter('Local private draft');
    form.render().choose('PRIVATE');
    await form.render().submit();

    const rejected = form.render();
    expect(rejected.error).toBe('Synthetic validation refused the post');
    expect(rejected.postBody).toBe('Local private draft');
    expect(rejected.selectedAudience).toBe('PRIVATE');
    await rejected.submit();
    expect(api).toHaveBeenCalledTimes(4);
    expect(
      vi
        .mocked(api)
        .mock.calls.filter((call) => call[0] === '/api/v1/posts')
        .map((call) => call[1]),
    ).toEqual([
      {
        method: 'POST',
        expectedStatus: 201,
        body: { body: 'Local private draft', audience: 'PRIVATE' },
      },
      {
        method: 'POST',
        expectedStatus: 201,
        body: { body: 'Local private draft', audience: 'PRIVATE' },
      },
    ]);

    const acknowledged = form.render();
    expect(acknowledged.status).toBe('Posted.');
    expect(acknowledged.postBody).toBe('');
    expect(acknowledged.selectedAudience).toBe('PUBLIC');
  });

  it('never sends the personal audience for an explicitly selected page author', async () => {
    const form = fixture();
    vi.mocked(api)
      .mockResolvedValueOnce(PROFILE)
      .mockResolvedValueOnce(pageReceipt('Local page draft'));
    form.render().enter('Local page draft');
    form.render().choose('FRIENDS');
    form.render().author(PAGE_ID);
    const page = form.render();
    expect(page.selectedAudience).toBeUndefined();
    await page.submit();
    expect(api).toHaveBeenNthCalledWith(2, '/api/v1/posts', {
      method: 'POST',
      expectedStatus: 201,
      body: { body: 'Local page draft', authorPageId: PAGE_ID },
    });
  });

  it('keeps the personal draft audience while the page-only audience control is absent', () => {
    const form = fixture();
    form.render().choose('CLOSE_FRIENDS');
    form.render().author(PAGE_ID);
    expect(form.render().selectedAudience).toBeUndefined();
    form.render().author('');
    expect(form.render().selectedAudience).toBe('CLOSE_FRIENDS');
    expect(api).not.toHaveBeenCalled();
  });

  it('preserves private draft and stops any duplicate write until the creator explicitly checks readback', async () => {
    const form = fixture();
    vi.mocked(api)
      .mockResolvedValueOnce(PROFILE)
      .mockResolvedValueOnce(personalReceipt('Local private draft', 'PUBLIC'));
    form.render().enter('Local private draft');
    form.render().choose('PRIVATE');
    await form.render().submit();

    const uncertain = form.render();
    expect(uncertain.error).toContain('could not confirm');
    expect(uncertain.postBody).toBe('Local private draft');
    expect(uncertain.selectedAudience).toBe('PRIVATE');
    expect(uncertain.submitDisabled).toBe(true);
    // Even an event that bypasses the disabled submit is blocked in the action.
    await uncertain.submit(true);
    expect(api).toHaveBeenCalledTimes(2);

    form.render().acknowledgeReadback();
    expect(form.render().submitDisabled).toBe(false);
    vi.mocked(api)
      .mockResolvedValueOnce(PROFILE)
      .mockResolvedValueOnce(personalReceipt('Local private draft', 'PRIVATE'));
    await form.render().submit();
    expect(api).toHaveBeenCalledTimes(4);
    expect(form.render().status).toBe('Posted.');
    expect(form.render().postBody).toBe('');
  });

  it('submits a valid scheduled private post only with its exact converted instant', async () => {
    const form = fixture();
    form.setCanSchedule(true);
    form.render().enter('Scheduled private draft');
    form.render().choose('PRIVATE');
    form.render().schedule(true);
    expect(form.render().submitDisabled).toBe(true);
    const local = '2027-01-01T12:00';
    const instant = scheduleCopy.localToInstant(local);
    form.render().when(local);
    expect(form.render().submitDisabled).toBe(false);
    vi.mocked(api)
      .mockResolvedValueOnce(PROFILE)
      .mockResolvedValueOnce({
        ...personalReceipt('Scheduled private draft', 'PRIVATE'),
        state: 'SCHEDULED',
        scheduledFor: instant,
      });
    await form.render().submit();
    expect(api).toHaveBeenNthCalledWith(2, '/api/v1/posts', {
      method: 'POST',
      expectedStatus: 201,
      body: { body: 'Scheduled private draft', audience: 'PRIVATE', scheduledFor: instant },
    });
    expect(form.render().postBody).toBe('');
  });

  it('never silently switches a scheduled draft to an immediate post when permission changes', async () => {
    const form = fixture();
    form.setCanSchedule(true);
    form.render().enter('Scheduled private draft');
    form.render().choose('PRIVATE');
    form.render().schedule(true);
    form.render().when('2027-01-01T12:00');
    form.setCanSchedule(false);
    expect(form.render().submitDisabled).toBe(true);
    // Bypassing the button does not turn the missing scheduled instant into an immediate write.
    await form.render().submit(true);
    expect(api).not.toHaveBeenCalled();
    expect(form.render().postBody).toBe('Scheduled private draft');

    form.render().chooseNow();
    expect(form.render().submitDisabled).toBe(false);
    vi.mocked(api)
      .mockResolvedValueOnce(PROFILE)
      .mockResolvedValueOnce(personalReceipt('Scheduled private draft', 'PRIVATE'));
    await form.render().submit();
    expect(api).toHaveBeenNthCalledWith(2, '/api/v1/posts', {
      method: 'POST',
      expectedStatus: 201,
      body: { body: 'Scheduled private draft', audience: 'PRIVATE' },
    });
    expect(form.render().postBody).toBe('');
  });

  it('allows a media-only private draft and preserves selected files if the receipt omits any of them', async () => {
    const form = fixture();
    const image: OwnedMediaChoice = {
      assetId: '00000000-0000-4000-8000-000000000010',
      kind: 'IMAGE',
      sourceCursor: null,
    };
    const video: OwnedMediaChoice = {
      assetId: '00000000-0000-4000-8000-000000000011',
      kind: 'VIDEO',
      sourceCursor: 'older-cursor',
    };
    const firstPage = {
      items: [{ media: { id: image.assetId, kind: image.kind, status: 'READY' } }],
    };
    const olderPage = {
      items: [{ media: { id: video.assetId, kind: video.kind, status: 'READY' } }],
    };
    const receiptBase = {
      id: POST_ID,
      isOwn: true,
      authorId: ACCOUNT_ID,
      state: 'PUBLISHED',
      audience: 'PRIVATE',
    };
    form.render().choose('PRIVATE');
    form.render().pickMedia([image, video]);
    expect(form.render().submitDisabled).toBe(false);
    vi.mocked(api)
      .mockResolvedValueOnce(PROFILE)
      .mockResolvedValueOnce({ mediaPerPostMax: 10 })
      .mockResolvedValueOnce(firstPage)
      .mockResolvedValueOnce(olderPage)
      .mockResolvedValueOnce({ ...receiptBase, media: [{ id: image.assetId }] });
    await form.render().submit();
    expect(api).toHaveBeenNthCalledWith(5, '/api/v1/posts', {
      method: 'POST',
      expectedStatus: 201,
      body: { audience: 'PRIVATE', mediaAssetIds: [image.assetId, video.assetId] },
    });
    expect(form.render().selectedMedia).toEqual([image, video]);
    expect(form.render().selectedAudience).toBe('PRIVATE');
    expect(form.render().submitDisabled).toBe(true);
    expect(form.render().error).toContain('could not confirm');
    await form.render().submit(true);
    expect(api).toHaveBeenCalledTimes(5);

    form.render().acknowledgeReadback();
    vi.mocked(api)
      .mockResolvedValueOnce(PROFILE)
      .mockResolvedValueOnce({ mediaPerPostMax: 10 })
      .mockResolvedValueOnce(firstPage)
      .mockResolvedValueOnce(olderPage)
      .mockResolvedValueOnce({
        ...receiptBase,
        media: [{ id: image.assetId }, { id: video.assetId }],
      });
    await form.render().submit();
    expect(form.render().status).toBe('Posted.');
    expect(form.render().selectedMedia).toEqual([]);
  });

  it('cancels the browser reset only while this specific composer is mounted', () => {
    const form = fixture();
    form.render();
    const active = new Event('reset', { cancelable: true });
    form.native.dispatchEvent(active);
    expect(active.defaultPrevented).toBe(true);
    form.unmount();
    const inactive = new Event('reset', { cancelable: true });
    form.native.dispatchEvent(inactive);
    expect(inactive.defaultPrevented).toBe(false);
  });
});

function tabStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    key: (index) => [...map.keys()][index] ?? null,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}
describe('Owner-scoped tab draft restoration and review', () => {
  const key = storageHelpers.draftStorageKey(ACCOUNT_ID);
  if (!key) throw Error('fixture key');
  it('restores private scheduled text on reload for only the exact owner', () => {
    const storage = tabStorage(),
      first = fixture(ACCOUNT_ID, storage);
    first.setCanSchedule(true);
    first.render().enter('Synthetic saved private draft');
    first.render().choose('PRIVATE');
    first.render().schedule(true);
    first.render().when('2027-01-01T12:00');
    first.render();
    expect(storageHelpers.readDraft(storage, key)).toMatchObject({
      status: 'ready',
      draft: { body: 'Synthetic saved private draft', audience: 'PRIVATE', scheduling: true },
    });
    const reload = fixture(ACCOUNT_ID, storage);
    reload.setCanSchedule(true);
    expect(reload.render().postBody).toBe('Synthetic saved private draft');
    expect(reload.render().selectedAudience).toBe('PRIVATE');
    expect(reload.render().selectedWhen).toBe('2027-01-01T12:00');
    expect(fixture(PAGE_ID, storage).render().postBody).toBe('');
    expect(api).not.toHaveBeenCalled();
  });
  it('persists the review marker synchronously before native submit and never retries after reload without acknowledgement', async () => {
    const storage = tabStorage(),
      first = fixture(ACCOUNT_ID, storage);
    first.render().enter('Synthetic uncertain draft');
    first.render().choose('PRIVATE');
    expect(first.render().beginSubmit()).toBe(true);
    expect(first.render().beginSubmit()).toBe(false);
    expect(storageHelpers.readDraft(storage, key)).toMatchObject({
      status: 'ready',
      draft: { reviewRequired: true },
    });
    const reload = fixture(ACCOUNT_ID, storage);
    expect(reload.render().postBody).toBe('Synthetic uncertain draft');
    expect(reload.render().submitDisabled).toBe(true);
    await reload.render().submit();
    expect(api).not.toHaveBeenCalled();
    reload.render().acknowledgeReadback();
    expect(reload.render().submitDisabled).toBe(false);
    vi.mocked(api)
      .mockResolvedValueOnce(PROFILE)
      .mockResolvedValueOnce(personalReceipt('Synthetic uncertain draft', 'PRIVATE'));
    await reload.render().submit();
    expect(reload.render().status).toBe('Posted.');
    expect(reload.render().postBody).toBe('');
    expect(storage.getItem(key)).toBeNull();
  });
  it('definite native refusal keeps draft and clears the pre-submit review marker', async () => {
    const storage = tabStorage(),
      first = fixture(ACCOUNT_ID, storage);
    first.render().enter('Synthetic retained draft');
    first.render().choose('PRIVATE');
    vi.mocked(api)
      .mockResolvedValueOnce(PROFILE)
      .mockRejectedValueOnce(new ApiError(422, undefined, 'Synthetic refusal'));
    await first.render().submit();
    first.render();
    expect(storageHelpers.readDraft(storage, key)).toMatchObject({
      status: 'ready',
      draft: { body: 'Synthetic retained draft', audience: 'PRIVATE', reviewRequired: false },
    });
    expect(fixture(ACCOUNT_ID, storage).render().submitDisabled).toBe(false);
  });
  it('restored media metadata contains no URLs or signed cursor and requires explicit reselection/removal', () => {
    const storage = tabStorage(),
      first = fixture(ACCOUNT_ID, storage);
    first.render().enter('Synthetic media draft');
    first.render().choose('PRIVATE');
    first.render().pickMedia([
      {
        assetId: POST_ID,
        kind: 'IMAGE',
        sourceCursor: 'synthetic-cursor',
        thumbnail: 'https://example.invalid/signed',
        altText: 'synthetic alt',
      },
    ]);
    first.render();
    const saved = storage.getItem(key) ?? '';
    expect(saved).not.toContain('synthetic-cursor');
    expect(saved).not.toContain('example.invalid');
    expect(saved).not.toContain('synthetic alt');
    const reload = fixture(ACCOUNT_ID, storage);
    expect(reload.render().selectedMedia).toEqual([
      { assetId: POST_ID, kind: 'IMAGE', sourceCursor: null },
    ]);
    expect(reload.render().submitDisabled).toBe(true);
    reload.render().removeRestoredMedia();
    expect(reload.render().selectedMedia).toEqual([]);
    expect(reload.render().submitDisabled).toBe(false);
  });
  it('malformed saved intent blocks until explicit discard without auto deleting bad record', () => {
    const storage = tabStorage();
    storage.setItem(key, '{malformed');
    const reload = fixture(ACCOUNT_ID, storage);
    expect(reload.render().submitDisabled).toBe(true);
    expect(storage.getItem(key)).toBe('{malformed');
    reload.render().discardSaved();
    expect(reload.render().postBody).toBe('');
    expect(storage.getItem(key)).toBeNull();
  });
  it('a saved publishing identity that no longer appears stays selected and blocked until deliberate change', () => {
    const storage = tabStorage();
    const unavailable = '00000000-0000-4000-8000-000000000099';
    const draft = storageHelpers.createDraft(
      'Synthetic page draft',
      'PRIVATE',
      unavailable,
      false,
      '',
      [],
      false,
    );
    expect(storageHelpers.saveDraft(storage, key, draft)).toBe(true);
    const reload = fixture(ACCOUNT_ID, storage);
    expect(reload.render().selectedAuthor).toBe(unavailable);
    expect(reload.render().submitDisabled).toBe(true);
    reload.render().author('');
    expect(reload.render().selectedAudience).toBe('PRIVATE');
    expect(reload.render().submitDisabled).toBe(false);
    expect(api).not.toHaveBeenCalled();
  });
  it('restored scheduled intent stays blocked if current capability is unavailable', () => {
    const storage = tabStorage();
    const draft = storageHelpers.createDraft(
      'Synthetic schedule draft',
      'PRIVATE',
      '',
      true,
      '2027-01-01T12:00',
      [],
      false,
    );
    expect(storageHelpers.saveDraft(storage, key, draft)).toBe(true);
    const reload = fixture(ACCOUNT_ID, storage);
    expect(reload.render().postBody).toBe('Synthetic schedule draft');
    expect(reload.render().selectedAudience).toBe('PRIVATE');
    expect(reload.render().submitDisabled).toBe(true);
    reload.render().chooseNow();
    expect(reload.render().submitDisabled).toBe(false);
    expect(api).not.toHaveBeenCalled();
  });
});

it('enables publication only for a deliberate valid immediate poll and retains private draft', () => {
  const store = tabStorage();
  const f = fixture(ACCOUNT_ID, store);
  f.setCanSchedule(true);
  f.render().choose('PRIVATE');
  f.render().addPoll();
  expect(f.render().submitDisabled).toBe(true);
  f.render().pollField('studio-poll-question', 'Synthetic question');
  f.render().pollField('studio-poll-option-0', 'First');
  f.render().pollField('studio-poll-option-1', 'Second');
  f.render().pollField('studio-poll-multiple', '', true);
  expect(f.render().submitDisabled).toBe(false);
  const stored = JSON.parse(
    store.getItem(storageHelpers.draftStorageKey(ACCOUNT_ID)!)!,
  ) as storageHelpers.StudioDraft;
  expect(stored.poll?.options).toEqual(['First', 'Second']);
  expect(stored.audience).toBe('PRIVATE');
  const restored = fixture(ACCOUNT_ID, store);
  expect(JSON.parse(restored.render().poll ?? '{}')).toEqual(stored.poll);
  restored.render().removePoll();
  expect(restored.render().poll).toBeUndefined();
  expect(restored.render().submitDisabled).toBe(true);
  restored.setCanSchedule(true);
  restored.render().schedule(true);
  expect(restored.render().pollAddDisabled).toBe(true);
});

it('preserves explicit personal reply and reshare draft on identity switch without widening', () => {
  const storage = tabStorage();
  const f = fixture(ACCOUNT_ID, storage);
  f.render().enter('Synthetic private post');
  f.render().choose('PRIVATE');
  expect(f.render().privacy).toBeUndefined();
  f.render().reply('FRIENDS');
  f.render().reshare(false);
  expect(JSON.parse(f.render().privacy ?? '{}')).toEqual({
    replySettings: 'FRIENDS',
    allowReshare: false,
  });
  f.render().author(PAGE_ID);
  expect(f.render().submitDisabled).toBe(true);
  expect(f.render().replyOptions).not.toContain('FOLLOWERS');
  expect(JSON.parse(f.render().privacy ?? '{}')).toEqual({
    replySettings: 'FRIENDS',
    allowReshare: false,
  });
  const reloaded = fixture(ACCOUNT_ID, storage);
  expect(reloaded.render().submitDisabled).toBe(true);
  reloaded.render().reply('NO_ONE');
  expect(reloaded.render().submitDisabled).toBe(false);
  expect(JSON.parse(reloaded.render().privacy ?? '{}')).toEqual({
    replySettings: 'NO_ONE',
    allowReshare: false,
  });
  reloaded.render().author('');
  expect(reloaded.render().selectedAudience).toBe('PRIVATE');
});

it('typed place label is optional, owner-persisted and invalid over-limit blocks rather than truncates', () => {
  const storage = tabStorage();
  const f = fixture(ACCOUNT_ID, storage);
  f.render().enter('Synthetic post');
  f.render().choose('PRIVATE');
  f.render().enterPlace('Synthetic place');
  expect(f.render().place).toBe('Synthetic place');
  expect(f.render().submitDisabled).toBe(false);
  const restored = fixture(ACCOUNT_ID, storage);
  expect(restored.render().place).toBe('Synthetic place');
  expect(restored.render().selectedAudience).toBe('PRIVATE');
  restored.render().enterPlace('x'.repeat(161));
  expect(restored.render().place).toBe('x'.repeat(161));
  expect(restored.render().submitDisabled).toBe(true);
  restored.render().removePlace();
  expect(restored.render().place).toBeUndefined();
  expect(restored.render().submitDisabled).toBe(false);
});

it('explicit local preview shows current intent without submitting or fetching media and closes deliberately', () => {
  const f = fixture(ACCOUNT_ID, tabStorage());
  f.render().enter('Synthetic private preview');
  f.render().choose('PRIVATE');
  f.render().enterPlace('Synthetic plaza');
  f.render().reply('NO_ONE');
  f.render().reshare(false);
  expect(f.render().previewContent).toBeUndefined();
  f.render().previewToggle();
  const node = f.render().previewContent;
  if (!node) throw Error('preview missing');
  const html = renderToStaticMarkup(node);
  expect(html).toContain('Synthetic private preview');
  expect(html).toContain('Only me');
  expect(html).toContain('Synthetic plaza');
  expect(html).toContain('No other people');
  expect(html).toContain('Not allowed');
  expect(html).toContain('Nothing is published');
  expect(api).not.toHaveBeenCalled();
  f.render().previewToggle();
  expect(f.render().previewContent).toBeUndefined();
  expect(f.render().postBody).toBe('Synthetic private preview');
});

it('unconfirmed origin can keep drafting without any publication or implicit identity switch', async () => {
  const f = fixture(null);
  f.render().enter('Synthetic unbound draft');
  expect(f.render().submitDisabled).toBe(true);
  await f.render().submit(true);
  expect(f.render().postBody).toBe('Synthetic unbound draft');
  expect(api).not.toHaveBeenCalled();
});
it('stale originating owner keeps private tab draft with no write', async () => {
  const storage = tabStorage();
  const f = fixture(ACCOUNT_ID, storage);
  f.render().enter('Synthetic private previous-owner draft');
  f.render().choose('PRIVATE');
  vi.mocked(api).mockResolvedValueOnce({ isSelf: true, userId: PAGE_ID });
  await f.render().submit();
  expect(f.render().postBody).toBe('Synthetic private previous-owner draft');
  expect(f.render().selectedAudience).toBe('PRIVATE');
  expect(f.render().error).toContain('publishing identity changed');
  expect(api).toHaveBeenCalledTimes(1);
});
