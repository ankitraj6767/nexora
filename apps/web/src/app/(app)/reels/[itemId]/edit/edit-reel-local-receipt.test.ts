import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';

type Form = typeof import('./EditReelForm').EditReelForm;
type Input = Parameters<typeof import('../../../shortvideo-actions').editReel>[0];
type Props = {
  children?: ReactNode;
  disabled?: boolean;
  role?: string;
  type?: string;
  value?: string;
  onChange?: (event: { target: { value: string } }) => void;
  onSubmit?: (event: { preventDefault: () => void }) => void;
};
type Value = Partial<Parameters<Form>[0]>;
type FakeResult = { ok: boolean; error?: string; captionSaved?: string };

function elements(node: ReactNode): ReactElement<Props>[] {
  if (!isValidElement<Props>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(elements)];
}

const output = ts.transpileModule(
  readFileSync(new URL('./EditReelForm.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'EditReelForm.tsx',
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
const load = compileFunction(output, ['exports', 'require']) as (
  exports: { EditReelForm: Form },
  dependency: (id: string) => unknown,
) => void;

function fixture() {
  const states: unknown[] = [];
  let index = 0;
  let changed = false;
  let pending: Promise<void> | undefined;
  const refresh = vi.fn();
  const editReel = vi.fn<(args: Input) => Promise<FakeResult>>(() => Promise.resolve({ ok: true }));
  const deleteReel = vi.fn();
  const compiled = {} as { EditReelForm: Form };
  const dependencies: Record<string, unknown> = {
    react: {
      useId: () => `fixture-${index++}`,
      useState: (initial: unknown) => {
        const at = index++;
        if (!(at in states)) states[at] = initial;
        return [
          states[at],
          (value: unknown) => {
            const next =
              typeof value === 'function'
                ? (value as (prior: unknown) => unknown)(states[at])
                : value;
            if (Object.is(next, states[at])) return;
            changed = true;
            states[at] = next;
          },
        ];
      },
      useTransition: () => [
        Boolean(pending),
        (run: () => Promise<void>) => {
          pending = run().finally(() => {
            pending = undefined;
          });
        },
      ],
    },
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    '@/i18n/client': { useT: () => (key: string) => key },
    'next/navigation': { useRouter: () => ({ refresh, push: vi.fn() }) },
    '../../../shortvideo-actions': { editReel, deleteReel },
  };
  load(compiled, (name) => {
    if (!(name in dependencies)) throw new Error(`Unexpected dependency: ${name}`);
    return dependencies[name];
  });

  return {
    editReel,
    refresh,
    render(props: Value = {}) {
      let nodes: ReactElement<Props>[] = [];
      for (let pass = 0; pass < 4; pass++) {
        index = 0;
        changed = false;
        nodes = elements(
          compiled.EditReelForm({
            itemId: 'fixture-item',
            postId: 'fixture-post',
            mediaId: 'fixture-media',
            caption: 'Original caption',
            altText: 'Original alt text',
            ...props,
          }),
        );
        if (!changed) break;
      }
      if (changed) throw new Error('Unstable component render');
      const caption = nodes.find(({ type }) => type === 'textarea')?.props;
      const altText = nodes.find(({ type }) => type === 'input')?.props;
      const submit = nodes.find(({ type, props: p }) => type === 'button' && p.type === 'submit');
      const form = nodes.find(({ type }) => type === 'form');
      return {
        caption: caption?.value,
        altText: altText?.value,
        editCaption: (value: string) => caption?.onChange?.({ target: { value } }),
        editAlt: (value: string) => altText?.onChange?.({ target: { value } }),
        notice: nodes.find(({ props: p }) => p.role === 'status')?.props.children,
        error: nodes.find(({ props: p }) => p.role === 'alert')?.props.children,
        canSubmit: !submit?.props.disabled,
        submit: async () => {
          if (submit?.props.disabled || !form?.props.onSubmit) throw new Error('Cannot submit');
          form.props.onSubmit({ preventDefault: vi.fn() });
          await pending;
        },
      };
    },
  };
}

describe('reel edit form partial write receipt', () => {
  it('shows the committed caption separately and retries only the alt draft even before readback', async () => {
    const form = fixture();
    form.editReel.mockResolvedValueOnce({
      ok: false,
      captionSaved: 'Server-normalised caption',
      error: 'Alt change is unconfirmed',
    });
    form.render().editCaption('Edited caption');
    form.render().editAlt('Changed alt text');
    await form.render().submit();

    const result = form.render();
    expect(result.caption).toBe('Server-normalised caption');
    expect(result.altText).toBe('Changed alt text');
    expect(result.notice).toBe('reels.captionSaved');
    expect(result.error).toBe('Alt change is unconfirmed');
    expect(form.refresh).toHaveBeenCalledOnce();
    await result.submit();

    expect(form.editReel.mock.calls).toEqual([
      [
        {
          itemId: 'fixture-item',
          postId: 'fixture-post',
          caption: 'Edited caption',
          mediaId: 'fixture-media',
          altText: 'Changed alt text',
        },
      ],
      [
        {
          itemId: 'fixture-item',
          postId: 'fixture-post',
          mediaId: 'fixture-media',
          altText: 'Changed alt text',
        },
      ],
    ]);
  });

  it('shows no saved confirmation on a lost caption response and retains both drafts', async () => {
    const form = fixture();
    form.editReel.mockResolvedValueOnce({ ok: false, error: 'Changes unconfirmed' });
    form.render().editCaption('Edited caption');
    form.render().editAlt('Changed alt text');
    await form.render().submit();
    const result = form.render();
    expect(result.caption).toBe('Edited caption');
    expect(result.altText).toBe('Changed alt text');
    expect(result.notice).toBeUndefined();
    expect(result.error).toBe('Changes unconfirmed');
    expect(form.refresh).not.toHaveBeenCalled();
  });

  it('lets a newer canonical caption replace an earlier acknowledged caption', async () => {
    const form = fixture();
    form.editReel.mockResolvedValueOnce({
      ok: false,
      captionSaved: 'Acknowledged caption',
      error: 'Alt change not confirmed',
    });
    form.render().editCaption('Edited caption');
    form.render().editAlt('Edited alt text');
    await form.render().submit();
    expect(form.render().caption).toBe('Acknowledged caption');

    expect(form.render({ caption: 'Newer caption', altText: 'Edited alt text' }).caption).toBe(
      'Newer caption',
    );
    const changedAgain = form.render();
    expect(changedAgain.caption).toBe('Original caption');
    expect(changedAgain.canSubmit).toBe(false);
  });

  it('never turns a fresh untouched alt projection or a changed asset into an edit', async () => {
    const form = fixture();
    form.render().editCaption('Edited caption');
    form.render().editAlt('A draft for the original asset');
    const changedAsset = form.render({ mediaId: 'fixture-other-media', altText: 'Other asset' });
    expect(changedAsset.altText).toBe('Other asset');
    await changedAsset.submit();
    expect(form.editReel).toHaveBeenCalledExactlyOnceWith({
      itemId: 'fixture-item',
      postId: 'fixture-post',
      caption: 'Edited caption',
    });
  });

  it('keeps trailing spaces while typing a new word without inventing a save', () => {
    const form = fixture();
    form.render().editCaption('Original caption ');
    form.render().editAlt('Original alt text ');
    const state = form.render();
    expect(state.caption).toBe('Original caption ');
    expect(state.altText).toBe('Original alt text ');
    expect(state.canSubmit).toBe(false);
    state.editCaption('Original caption continued');
    expect(form.render().canSubmit).toBe(true);
  });
});
