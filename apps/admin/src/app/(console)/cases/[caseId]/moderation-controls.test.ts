import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { beforeEach, expect, it, vi } from 'vitest';
import * as formats from '@/lib/format';
import * as types from '@/lib/types';
import * as decisions from './decision-input';
import type { ActionResult } from '@/lib/action-result';

type Props = {
  children?: ReactNode;
  disabled?: boolean;
  id?: string;
  value?: string;
  role?: string;
  label?: string;
  onConfirm?: () => Promise<void>;
  onClick?: () => void;
  onChange?: (e: { target: { value: string } }) => void;
  onSubmit?: (e: { preventDefault: () => void; currentTarget: object }) => void;
  result?: ActionResult;
};
const caseId = '00000000-0000-4000-8000-000000000001';
const lockToken = '00000000-0000-4000-8000-000000000002';
const decisionId = '00000000-0000-4000-8000-000000000003';
const command = {
  action: 'NO_ACTION',
  policyRule: 'synthetic.rule.example',
  caseId,
  lockToken,
  rationale: 'Synthetic review',
};
const decide = vi.fn(),
  confirmDecision = vi.fn(),
  escalateCase = vi.fn(),
  reload = vi.fn();
function elements(node: ReactNode): ReactElement<Props>[] {
  if (!isValidElement<Props>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(elements)];
}
function fixture(kind: 'DecisionForm' | 'ConfirmDecision' | 'EscalateButton', targetType = 'POST') {
  let at = 0;
  const hooks: unknown[] = [];
  const data = new FormData();
  for (const [key, value] of Object.entries(command)) data.set(key, value);
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': { default: 'fixture-link' },
    '@/lib/types': types,
    '@/lib/format': formats,
    '@/lib/limits': { ESCALATION_NOTE_MAX: 1000 },
    './decision-input': decisions,
    './actions': { decide, confirmDecision, escalateCase },
    '../../Confirm': { ConfirmButton: 'fixture-confirm', Feedback: 'fixture-feedback' },
    '../Confirm': { ConfirmButton: 'fixture-confirm', Feedback: 'fixture-feedback' },
    react: {
      useId: () => 'fixture',
      useRef: (value: unknown) => {
        const i = at++;
        if (!(i in hooks)) hooks[i] = { current: value };
        return hooks[i];
      },
      useState: (value: unknown) => {
        const i = at++;
        if (!(i in hooks)) hooks[i] = value;
        return [
          hooks[i],
          (next: unknown) => {
            hooks[i] = next;
          },
        ];
      },
    },
  };
  const file =
    kind === 'ConfirmDecision' ? '../../escalations/ConfirmDecision.tsx' : `./${kind}.tsx`;
  const source = ts.transpileModule(readFileSync(new URL(file, import.meta.url), 'utf8'), {
    fileName: file,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
  type Component = (props: {
    caseId: string;
    lockToken: string;
    decisionId: string;
    action: string;
    policyRule: string;
    targetLabel: string;
    targetType: string;
    assignedToYou: boolean;
  }) => ReactNode;
  const exports = {} as Record<string, Component>;
  const load = compileFunction(source, ['exports', 'require', 'window', 'FormData']) as (
    exports: Record<string, Component>,
    dep: (name: string) => unknown,
    window: { location: { reload: typeof reload } },
    formData: () => FormData,
  ) => void;
  load(
    exports,
    (name) => {
      if (!(name in deps)) throw Error(name);
      return deps[name];
    },
    { location: { reload } },
    function () {
      return data;
    },
  );
  return {
    data,
    render: () => {
      at = 0;
      const component = exports[kind];
      if (!component) throw Error('Missing actual component');
      const nodes = elements(
        component({
          caseId,
          lockToken,
          decisionId,
          action: 'NO_ACTION',
          policyRule: command.policyRule,
          targetLabel: 'Synthetic',
          targetType,
          assignedToYou: true,
        }),
      );
      return {
        submit: nodes.find((n) => n.type === 'form')?.props,
        record: nodes.find((n) => n.type === 'button' && n.props.children === 'Record decision')
          ?.props,
        review: nodes.find((n) => n.type === 'button' && n.props.children === 'Review decision')
          ?.props,
        reload: nodes.find(
          (n) =>
            n.type === 'button' &&
            (n.props.children === 'Reload case' ||
              n.props.children === 'Refresh confirmation queue'),
        )?.props,
        confirm: nodes.find((n) => n.type === 'fixture-confirm')?.props,
        note: nodes.find((n) => n.type === 'textarea')?.props,
        feedback: nodes.find((n) => n.type === 'fixture-feedback')?.props,
        status: nodes.find((n) => n.props.role === 'status'),
        alert: nodes.find((n) => n.props.role === 'alert'),
        text: nodes.filter((n) => n.type === 'p').map((n) => n.props.children),
        options: nodes.filter((n) => n.type === 'option').map((n) => n.props),
      };
    },
  };
}
beforeEach(() => vi.resetAllMocks());
it('decision review never writes until explicit confirmation; transport loss retains read-only reconciliation and blocks duplicate', async () => {
  const f = fixture('DecisionForm');
  decide.mockRejectedValue(new Error('transport'));
  f.render().submit?.onSubmit?.({ preventDefault: vi.fn(), currentTarget: {} });
  expect(decide).not.toHaveBeenCalled();
  const click = f.render().record?.onClick;
  click?.();
  click?.();
  await vi.waitFor(() => expect(f.render().alert).toBeDefined());
  expect(decide).toHaveBeenCalledExactlyOnceWith({}, f.data);
  expect(f.render().status).toBeUndefined();
  expect(f.render().reload).toBeDefined();
  expect(f.render().review?.disabled).toBe(true);
});
it('exact confirmed decision renders authoritative receipt once', async () => {
  const f = fixture('DecisionForm');
  decide.mockResolvedValue({
    outcome: {
      decisionId,
      action: 'NO_ACTION',
      policyRule: command.policyRule,
      strikeIssued: false,
      labelsApplied: [],
      restrictionsApplied: [],
      awaitingConfirmation: false,
    },
  });
  f.render().submit?.onSubmit?.({ preventDefault: vi.fn(), currentTarget: {} });
  const click = f.render().record?.onClick;
  click?.();
  click?.();
  await vi.waitFor(() => expect(f.render().status).toBeDefined());
  expect(decide).toHaveBeenCalledOnce();
});
it('second approver transport loss cannot retry and refreshes queue only explicitly', async () => {
  const f = fixture('ConfirmDecision');
  confirmDecision.mockRejectedValue(new Error('transport'));
  const click = f.render().confirm?.onConfirm;
  await Promise.all([click?.(), click?.()]);
  expect(confirmDecision).toHaveBeenCalledExactlyOnceWith(decisionId);
  expect(f.render().feedback?.result?.actionUnconfirmed).toBe(true);
  expect(f.render().confirm).toBeUndefined();
  f.render().reload?.onClick?.();
  expect(reload).toHaveBeenCalledOnce();
});
it('escalation transport loss keeps the note and requires claim reload without replay', async () => {
  const f = fixture('EscalateButton');
  const draft = 'Synthetic routing note retained';
  f.render().note?.onChange?.({ target: { value: draft } });
  escalateCase.mockRejectedValue(new Error('transport'));
  const click = f.render().confirm?.onConfirm;
  await Promise.all([click?.(), click?.()]);
  expect(escalateCase).toHaveBeenCalledExactlyOnceWith(caseId, draft);
  expect(f.render().confirm).toBeUndefined();
  expect(f.render().reload).toBeDefined();
  expect(f.render().feedback?.result?.error).toContain('could not confirm');
  f.render().reload?.onClick?.();
  expect(reload).toHaveBeenCalledOnce();
});

it('page review omits unsupported content enforcement, refuses a stale selected action before any write', () => {
  const f = fixture('DecisionForm', 'PAGE');
  const values = f.render().options.map((option) => option.value);
  expect(values).not.toContain('CONTENT_REMOVAL');
  expect(values).not.toContain('CONTENT_REACH_LIMIT');
  expect(values).not.toContain('CONTENT_LABEL_SENSITIVE');
  expect(values).toContain('WARNING');
  f.data.set('action', 'CONTENT_REMOVAL');
  f.render().submit?.onSubmit?.({ preventDefault: vi.fn(), currentTarget: {} });
  expect(f.render().alert).toBeDefined();
  expect(f.render().record?.disabled).toBe(true);
  expect(decide).not.toHaveBeenCalled();
});
it('community reach limit is explicitly recommendation-only, not a quarantine or removal', () => {
  const f = fixture('DecisionForm', 'COMMUNITY');
  const reach = f.render().options.find((option) => option.value === 'CONTENT_REACH_LIMIT');
  expect(reach?.children).toBe('Content reach limit (recommendations only)');
  expect(f.render().options.map((option) => option.value)).not.toContain('CONTENT_REMOVAL');
});
