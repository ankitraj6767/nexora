import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import type { ActionResult } from './actions';
import type { fileReport } from './report-actions';

type Dialog = typeof import('./ReportDialog').ReportDialog;
type Props = {
  children?: ReactNode;
  type?: string;
  disabled?: boolean;
  onClick?: () => void;
  onChange?: (event: { target: { value?: string; checked?: boolean } }) => void;
};
const output = ts.transpileModule(
  readFileSync(new URL('./ReportDialog.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'ReportDialog.tsx',
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
const fixtureId = '11111111-1111-4111-8111-111111111111';
const sources = { POST: 'POST_DETAIL', PROFILE: 'PROFILE' } as const;

function elements(node: ReactNode): ReactElement<Props>[] {
  if (!isValidElement<Props>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(elements)];
}

function mount(targetType: keyof typeof sources, haveReasons = true) {
  const slots: unknown[] = [];
  let index = 0;
  let pending = false;
  let completion: Promise<void> | undefined;
  const report = vi.fn<typeof fileReport>();
  const deps: Record<string, unknown> = {
    react: {
      useState: (initial: unknown) => {
        const at = index++;
        if (!(at in slots)) slots[at] = initial;
        return [slots[at], (value: unknown) => (slots[at] = value)];
      },
      useId: () => 'fixture-form',
      useRef: (initial: unknown) => {
        const at = index++;
        if (!(at in slots)) slots[at] = { current: initial };
        return slots[at];
      },
      useEffect: () => undefined,
      useTransition: () => [
        pending,
        (run: () => Promise<void>) => {
          pending = true;
          completion = run().finally(() => (pending = false));
        },
      ],
    },
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    '@nexora/design-tokens': { brand: { name: 'Fixture' } },
    '@/i18n/client': { useT: () => (key: string) => key },
    './report-actions': { fileReport: report },
  };
  const exports = {} as { ReportDialog: Dialog };
  const load = compileFunction(output, ['exports', 'require']) as (
    exports: { ReportDialog: Dialog },
    find: (name: string) => unknown,
  ) => void;
  load(exports, (name) => {
    if (!(name in deps)) throw Error(`Unexpected report fixture dependency: ${name}`);
    return deps[name];
  });

  function render() {
    index = 0;
    return exports.ReportDialog({
      targetType,
      targetId: fixtureId,
      targetLabel: 'Fixture target',
      sourceSurface: sources[targetType],
      reasons: haveReasons ? [{ reason: 'SPAM', isCatchAll: false }] : [],
    });
  }
  function button(label: string) {
    return elements(render()).find(
      (node) => node.type === 'button' && renderToStaticMarkup(node).includes(label),
    );
  }
  return {
    html: () => renderToStaticMarkup(render()),
    button,
    open: () => button('report.open')?.props.onClick?.(),
    choose: () =>
      elements(render())
        .find((node) => node.type === 'select')
        ?.props.onChange?.({ target: { value: 'SPAM' } }),
    chooseLegacyBlockIfOffered: () =>
      elements(render())
        .find((node) => node.type === 'input' && node.props.type === 'checkbox')
        ?.props.onChange?.({ target: { checked: true } }),
    submit: () => button('report.send')?.props.onClick?.(),
    completed: () => completion,
    report,
  };
}

function deferred() {
  let finish!: (result: ActionResult) => void;
  const result = new Promise<ActionResult>((settle) => (finish = settle));
  return { result, finish };
}

it.each(['POST', 'PROFILE'] as const)(
  'acknowledges a %s report but cannot assert an unperformed block',
  async (target) => {
    const dialog = mount(target);
    dialog.open();
    dialog.choose();
    // Exact stock offered this toggle even though the backend only recorded a metadata bit.
    dialog.chooseLegacyBlockIfOffered();
    const action = deferred();
    dialog.report.mockReturnValueOnce(action.result);
    dialog.submit();
    expect(dialog.html()).not.toContain('report.sentTitle');

    action.finish({ ok: true });
    await dialog.completed();
    expect(dialog.html()).toContain('report.sentTitle');
    expect(dialog.html()).toContain('report.sentBody');
    expect(dialog.html()).not.toContain('report.sentBlocked');
    expect(dialog.report).toHaveBeenCalledExactlyOnceWith(
      target,
      fixtureId,
      'SPAM',
      '',
      false,
      sources[target],
    );
  },
);

it('does not show or submit the unsupported block choice, and leaves refusal as refusal', async () => {
  const dialog = mount('POST');
  dialog.open();
  expect(dialog.html()).not.toContain('report.alsoBlock');
  dialog.choose();
  dialog.report.mockResolvedValueOnce({ ok: false, error: 'Fixture report refused.' });
  dialog.submit();
  await dialog.completed();
  expect(dialog.html()).toContain('Fixture report refused.');
  expect(dialog.html()).not.toContain('report.sentTitle');
  expect(dialog.report).toHaveBeenCalledExactlyOnceWith(
    'POST',
    fixtureId,
    'SPAM',
    '',
    false,
    sources.POST,
  );
});

it('preserves the existing unavailable reasons guard without sending anything', () => {
  const dialog = mount('POST', false);
  dialog.open();
  expect(dialog.html()).toContain('report.reasonsError');
  expect(dialog.button('report.send')).toBeUndefined();
  expect(dialog.report).not.toHaveBeenCalled();
});
