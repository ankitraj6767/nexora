import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import type { ActionResult } from './actions';
import type { fileReport } from './report-actions';
import { reportReasonLabel } from '@/lib/report-reason-label';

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
const fixtureViewer = '22222222-2222-4222-8222-222222222222';
const sources = {
  POST: 'POST_DETAIL',
  PROFILE: 'PROFILE',
  COMMENT: 'COMMENT_THREAD',
  MESSAGE: 'MESSAGE_THREAD',
  STORY: 'STORY_VIEWER',
  COMMUNITY: 'COMMUNITY_SHELL',
} as const;

function elements(node: ReactNode): ReactElement<Props>[] {
  if (!isValidElement<Props>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(elements)];
}

function mount(targetType: keyof typeof sources, haveReasons = true) {
  const slots: unknown[] = [];
  let index = 0;
  let viewer: string | undefined = fixtureViewer;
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
      useEffect: (effect: () => void | (() => void)) => {
        effect();
      },
    },
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    '@nexora/design-tokens': { brand: { name: 'Fixture' } },
    '@/i18n/client': { useT: () => (key: string) => key },
    '@/app/_post/reactions': { useReactionViewer: () => viewer },
    '@/lib/report-reason-label': { reportReasonLabel },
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
      expectedViewerId: fixtureViewer,
      ...(targetType === 'COMMUNITY'
        ? { expectedCommunityOwnerId: '33333333-3333-4333-8333-333333333333' }
        : {}),
      targetLabel: 'Fixture target',
      sourceSurface: sources[targetType],
      reasons: haveReasons ? [{ reason: 'SPAM', isCatchAll: false }] : [],
      compact: targetType !== 'POST' && targetType !== 'PROFILE',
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
    completed: async () => {
      for (let i = 0; i < 12; i += 1) await Promise.resolve();
    },
    fillDetail: (value: string) =>
      elements(render())
        .find((node) => node.type === 'textarea')
        ?.props.onChange?.({ target: { value } }),
    retireViewer: () => {
      viewer = '33333333-3333-4333-8333-333333333333';
      render();
    },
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
      fixtureViewer,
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
    fixtureViewer,
  );
});

it('preserves the existing unavailable reasons guard without sending anything', () => {
  const dialog = mount('POST', false);
  dialog.open();
  expect(dialog.html()).toContain('report.reasonsError');
  expect(dialog.button('report.send')).toBeUndefined();
  expect(dialog.report).not.toHaveBeenCalled();
});

it('keeps an uncertain draft and locks resubmission with a read-only review link', async () => {
  const dialog = mount('POST');
  dialog.open();
  dialog.choose();
  dialog.fillDetail('Synthetic report detail, retained');
  const action = deferred();
  dialog.report.mockReturnValueOnce(action.result);
  dialog.submit();
  dialog.submit();
  expect(dialog.report).toHaveBeenCalledTimes(1);
  action.finish({ ok: false, code: 'REPORT_WRITE_UNCONFIRMED' });
  await dialog.completed();
  expect(dialog.html()).toContain('Synthetic report detail, retained');
  expect(dialog.html()).toContain('reportHistory.unconfirmed');
  expect(dialog.html()).toContain('href="/settings/reports"');
  expect(dialog.button('report.send')?.props.disabled).toBe(true);
  dialog.submit();
  expect(dialog.report).toHaveBeenCalledTimes(1);
  expect(dialog.html()).not.toContain('report.sentTitle');
});

it('retiring the owner hides the previous account draft and ignores a late success', async () => {
  const dialog = mount('PROFILE');
  dialog.open();
  dialog.choose();
  dialog.fillDetail('Previous private draft');
  const action = deferred();
  dialog.report.mockReturnValueOnce(action.result);
  dialog.submit();
  dialog.retireViewer();
  action.finish({ ok: true });
  await dialog.completed();
  expect(dialog.html()).not.toContain('Previous private draft');
  expect(dialog.html()).not.toContain('report.sentTitle');
  expect(dialog.report).toHaveBeenCalledTimes(1);
});

it.each(['COMMENT', 'MESSAGE', 'STORY'] as const)(
  'renders a true %s receipt for the current owner and describes private review',
  async (targetType) => {
    const dialog = mount(targetType);
    dialog.open();
    dialog.choose();
    if (targetType === 'MESSAGE') expect(dialog.html()).toContain('reportHistory.messageContext');
    else expect(dialog.html()).not.toContain('reportHistory.messageContext');
    dialog.report.mockResolvedValueOnce({ ok: true });
    dialog.submit();
    await dialog.completed();
    expect(dialog.report).toHaveBeenCalledExactlyOnceWith(
      targetType,
      fixtureId,
      'SPAM',
      '',
      false,
      sources[targetType],
      fixtureViewer,
    );
    expect(dialog.html()).toContain('report.sentTitle');
    expect(dialog.html()).toContain('reportHistory.sentPrivate');
    expect(dialog.html()).not.toContain('report.sentBlocked');
  },
);

it('community exact shell submission passes captured owner scope and never claims restriction', async () => {
  const dialog = mount('COMMUNITY');
  dialog.open();
  dialog.choose();
  dialog.report.mockResolvedValueOnce({ ok: true });
  dialog.submit();
  await dialog.completed();
  expect(dialog.report).toHaveBeenCalledExactlyOnceWith(
    'COMMUNITY',
    fixtureId,
    'SPAM',
    '',
    false,
    'COMMUNITY_SHELL',
    fixtureViewer,
    '33333333-3333-4333-8333-333333333333',
  );
  expect(dialog.html()).toContain('reportHistory.communitySent');
  expect(dialog.html()).not.toContain('reportHistory.sentPrivate');
});
it('known duplicate community report remains review-only, no repeat or new success assertion', async () => {
  const dialog = mount('COMMUNITY');
  dialog.open();
  dialog.choose();
  dialog.report.mockResolvedValueOnce({ ok: false, code: 'ALREADY_REPORTED' });
  dialog.submit();
  await dialog.completed();
  dialog.submit();
  expect(dialog.report).toHaveBeenCalledTimes(1);
  expect(dialog.html()).toContain('reportHistory.communityAlreadyReported');
  expect(dialog.html()).toContain('/settings/reports');
  expect(dialog.html()).not.toContain('report.sentTitle');
  expect(dialog.button('report.send')?.props.disabled).toBe(true);
});
