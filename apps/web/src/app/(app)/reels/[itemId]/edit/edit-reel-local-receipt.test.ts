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
  onClick?: () => void;
  onSubmit?: (event: { preventDefault: () => void }) => void;
};
type Value = Partial<Parameters<Form>[0]>;
type FakeResult = {
  ok: boolean;
  error?: string;
  captionSaved?: string;
  altTextSaved?: string;
  unconfirmed?: boolean;
};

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
  let activeViewer = 'fixture-owner';
  const refresh = vi.fn();
  const editReel = vi.fn<(args: Input) => Promise<FakeResult>>((args) =>
    Promise.resolve({
      ok: true,
      ...(args.caption === undefined ? {} : { captionSaved: args.caption.trim() }),
      ...(args.altText === undefined ? {} : { altTextSaved: args.altText.trim() }),
    }),
  );
  const deleteReel = vi.fn(() => Promise.resolve({ ok: true }));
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
      useRef: (current: unknown) => {
        const at = index++;
        if (!(at in states)) states[at] = { current };
        return states[at];
      },
      useEffect: (effect: () => void) => effect(),
    },
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    '@/app/_post/reactions': { useReactionViewer: () => activeViewer },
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
    deleteReel,
    refresh,
    retire: () => {
      activeViewer = 'different-owner';
    },
    render(props: Value = {}) {
      let nodes: ReactElement<Props>[] = [];
      for (let pass = 0; pass < 4; pass++) {
        index = 0;
        changed = false;
        nodes = elements(
          compiled.EditReelForm({
            itemId: 'fixture-item',
            expectedViewerId: 'fixture-owner',
            ownerHandle: 'fixture-handle',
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
        canSubmit: !!submit && !submit.props.disabled,
        clickDelete: () =>
          nodes
            .find(({ type, props: p }) => type === 'button' && p.children === 'reels.delete')
            ?.props.onClick?.(),
        confirmDelete: async () => {
          const control = nodes.find(
            ({ type, props: p }) => type === 'button' && p.children === 'reels.deleteConfirm',
          );
          if (!control || control.props.disabled) throw Error('Cannot delete');
          control.props.onClick?.();
          for (let i = 0; i < 8; i++) await Promise.resolve();
        },
        canConfirmDelete: nodes.some(
          ({ type, props: p }) =>
            type === 'button' && p.children === 'reels.deleteConfirm' && !p.disabled,
        ),
        submit: async () => {
          if (submit?.props.disabled || !form?.props.onSubmit) throw new Error('Cannot submit');
          form.props.onSubmit({ preventDefault: vi.fn() });
          for (let i = 0; i < 8; i++) await Promise.resolve();
        },
      };
    },
  };
}

describe('reel edit form partial write receipt', () => {
  it('shows committed caption separately and permits only the definitively refused alt draft after correction', async () => {
    const form = fixture();
    form.editReel.mockResolvedValueOnce({
      ok: false,
      captionSaved: 'Edited caption',
      error: 'Alt field refused',
    });
    form.render().editCaption('Edited caption');
    form.render().editAlt('Changed alt text');
    await form.render().submit();
    const result = form.render();
    expect(result.caption).toBe('Edited caption');
    expect(result.altText).toBe('Changed alt text');
    expect(result.notice).toBe('reels.captionSaved');
    expect(result.error).toBe('Alt field refused');
    expect(form.refresh).toHaveBeenCalledOnce();
    result.editAlt('Corrected alt text');
    await form.render().submit();
    expect(form.editReel.mock.calls).toEqual([
      [
        {
          itemId: 'fixture-item',
          postId: 'fixture-post',
          mediaId: 'fixture-media',
          expectedViewerId: 'fixture-owner',
          baseCaption: 'Original caption',
          baseAltText: 'Original alt text',
          caption: 'Edited caption',
          altText: 'Changed alt text',
        },
      ],
      [
        {
          itemId: 'fixture-item',
          postId: 'fixture-post',
          mediaId: 'fixture-media',
          expectedViewerId: 'fixture-owner',
          baseCaption: 'Edited caption',
          baseAltText: 'Original alt text',
          altText: 'Corrected alt text',
        },
      ],
    ]);
    expect(form.render().altText).toBe('Corrected alt text');
  });
  it('partial confirmed caption and unknown alt retains draft and locks all further changes', async () => {
    const form = fixture();
    form.editReel.mockResolvedValueOnce({
      ok: false,
      captionSaved: 'Edited caption',
      error: 'Alt unknown',
      unconfirmed: true,
    });
    form.render().editCaption('Edited caption');
    form.render().editAlt('Changed alt text');
    await form.render().submit();
    const result = form.render();
    expect(result.caption).toBe('Edited caption');
    expect(result.altText).toBe('Changed alt text');
    expect(result.notice).toBe('reels.captionSaved');
    expect(result.error).toBe('Alt unknown');
    expect(result.canSubmit).toBe(false);
    expect(form.editReel).toHaveBeenCalledTimes(1);
  });
  it('no saved confirmation on a lost caption response; retains both drafts and prevents replay', async () => {
    const form = fixture();
    form.editReel.mockResolvedValueOnce({
      ok: false,
      error: 'Changes unconfirmed',
      unconfirmed: true,
    });
    form.render().editCaption('Edited caption');
    form.render().editAlt('Changed alt text');
    await form.render().submit();
    const result = form.render();
    expect(result.caption).toBe('Edited caption');
    expect(result.altText).toBe('Changed alt text');
    expect(result.notice).toBeUndefined();
    expect(result.error).toBe('Changes unconfirmed');
    expect(result.canSubmit).toBe(false);
    expect(form.refresh).not.toHaveBeenCalled();
  });
  it('reconciles new actual canonical source instead of preserving stale confirmed local receipt', async () => {
    const form = fixture();
    form.render().editCaption('Edited caption');
    form.render().editAlt('Edited alt text');
    await form.render().submit();
    expect(form.render().caption).toBe('Edited caption');
    expect(form.render({ caption: 'Newer caption', altText: 'Edited alt text' }).caption).toBe(
      'Newer caption',
    );
    expect(form.render({ caption: 'Newer caption', altText: 'Edited alt text' }).canSubmit).toBe(
      false,
    );
  });
  it('retires a changed asset or viewer instead of redirecting the old draft into an unrelated owner scope', () => {
    const form = fixture();
    form.render().editCaption('Edited caption');
    form.render().editAlt('A draft for the original asset');
    expect(form.render({ mediaId: 'fixture-other-media', altText: 'Other asset' }).canSubmit).toBe(
      false,
    );
    expect(form.editReel).not.toHaveBeenCalled();
    const other = fixture();
    other.render().editCaption('Edited caption');
    other.retire();
    expect(other.render().canSubmit).toBe(false);
    expect(other.editReel).not.toHaveBeenCalled();
  });
  it('confirmed delete remains truthful and locked even if native navigation cannot execute', async () => {
    const form = fixture();
    form.render().clickDelete();
    await form.render().confirmDelete();
    expect(form.render().notice).toBe('reels.deletedConfirmed');
    expect(form.render().canConfirmDelete).toBe(false);
    expect(form.deleteReel).toHaveBeenCalledExactlyOnceWith({
      itemId: 'fixture-item',
      postId: 'fixture-post',
      mediaId: 'fixture-media',
      expectedViewerId: 'fixture-owner',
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
