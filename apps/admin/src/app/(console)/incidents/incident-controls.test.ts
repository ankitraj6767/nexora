import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { beforeEach, expect, it, vi } from 'vitest';
import type { Incident } from '@/lib/types';
import * as display from './display';
import { isUuid } from '@/lib/validate';
type Props = {
  children?: ReactNode;
  id?: string;
  value?: string;
  label?: string;
  disabled?: boolean;
  href?: string;
  onChange?: (event: { target: { value: string } }) => void;
  onClick?: () => void;
  onConfirm?: () => Promise<void>;
};
type Component = typeof import('./IncidentForm').IncidentForm;
const item: Incident = {
  id: '00000000-0000-4000-8000-000000000001',
  createdBy: '00000000-0000-4000-8000-000000000002',
  updatedBy: '00000000-0000-4000-8000-000000000002',
  title: 'Synthetic fixture',
  severity: 'SEV4',
  status: 'OPEN',
  startedAt: '2026-12-25T12:00:00.123456Z',
  createdAt: '2026-12-25T12:00:00.123456Z',
  updatedAt: '2026-12-25T12:00:00.123456Z',
  summary: 'Synthetic summary',
  runbookId: 'RB-07',
  mitigatedAt: null,
  resolvedAt: null,
};
const open = vi.fn(),
  edit = vi.fn(),
  read = vi.fn(),
  refresh = vi.fn(),
  assign = vi.fn();
const source = ts.transpileModule(
  readFileSync(new URL('./IncidentForm.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'IncidentForm.tsx',
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
const load = compileFunction(source, ['exports', 'require', 'window']) as (
  exports: { IncidentForm: Component },
  dependency: (name: string) => unknown,
  window: { location: { assign: (path: string) => void } },
) => void;
function elements(node: ReactNode): ReactElement<Props>[] {
  if (!isValidElement<Props>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(elements)];
}
function fixture(existing?: Incident) {
  const hooks: unknown[] = [];
  let at = 0;
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    '@/lib/limits': { INCIDENT_SUMMARY_MAX: 4000, INCIDENT_TITLE_MAX: 200 },
    '@/lib/validate': { isUuid },
    '../Confirm': { ConfirmButton: 'fixture-confirm', Feedback: 'fixture-feedback' },
    'next/navigation': { useRouter: () => ({ refresh }) },
    './display': display,
    './actions': { openIncident: open, updateIncident: edit, reloadIncident: read },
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
          (v: unknown) => {
            hooks[i] = v;
          },
        ];
      },
    },
  };
  const exports = {} as { IncidentForm: Component };
  load(
    exports,
    (name) => {
      if (!(name in deps)) throw Error(name);
      return deps[name];
    },
    { location: { assign } },
  );
  return {
    render: () => {
      at = 0;
      const nodes = elements(exports.IncidentForm({ existing }));
      return {
        field: (name: string) =>
          nodes.find((n) => n.props.id === `fixture-${name}` && n.props.onChange)?.props,
        confirm: nodes.find((n) => n.type === 'fixture-confirm')?.props,
        radio: (val: string) =>
          nodes.find((n) => n.type === 'input' && n.props.value === val)?.props,
        read: nodes.find((n) => n.type === 'button' && n.props.children === 'Read current incident')
          ?.props,
        list: nodes.find((n) => n.type === 'a' && n.props.href === '/incidents')?.props,
      };
    },
  };
}
beforeEach(() => vi.resetAllMocks());
it('lost open receipt locks duplicate incident create, retains title and summary, exposes read-only list', async () => {
  const f = fixture();
  f
    .render()
    .field('title')
    ?.onChange?.({ target: { value: item.title } });
  f
    .render()
    .field('summary')
    ?.onChange?.({ target: { value: item.summary ?? '' } });
  open.mockRejectedValue(new Error('transport'));
  const send = f.render().confirm?.onConfirm;
  await Promise.all([send?.(), send?.()]);
  expect(open).toHaveBeenCalledTimes(1);
  expect(assign).not.toHaveBeenCalled();
  expect(f.render().confirm?.disabled).toBe(true);
  expect(f.render().field('title')?.value).toBe(item.title);
  expect(f.render().list).toBeDefined();
});
it('exact incident receipt navigates to new native detail only once', async () => {
  const f = fixture();
  f
    .render()
    .field('title')
    ?.onChange?.({ target: { value: item.title } });
  open.mockResolvedValue({ success: 'Opened', incident: item });
  await f.render().confirm?.onConfirm?.();
  expect(assign).toHaveBeenCalledExactlyOnceWith(`/incidents/${item.id}`);
  await f.render().confirm?.onConfirm?.();
  expect(open).toHaveBeenCalledTimes(1);
});
it('uncertain edit retains draft and original start precision; explicit read unlocks without replay', async () => {
  const f = fixture(item);
  f
    .render()
    .field('summary')
    ?.onChange?.({ target: { value: 'Retained synthetic draft' } });
  f
    .render()
    .radio('MITIGATED')
    ?.onChange?.({ target: { value: 'MITIGATED' } });
  edit.mockRejectedValue(new Error('lost receipt'));
  const send = f.render().confirm?.onConfirm;
  await Promise.all([send?.(), send?.()]);
  expect(edit).toHaveBeenCalledExactlyOnceWith(item, {
    title: item.title,
    severity: item.severity,
    status: 'MITIGATED',
    startedAt: '',
    summary: 'Retained synthetic draft',
    runbookId: 'RB-07',
  });
  expect(f.render().confirm?.disabled).toBe(true);
  expect(f.render().field('summary')?.value).toBe('Retained synthetic draft');
  read.mockResolvedValue({ incident: item });
  f.render().read?.onClick?.();
  await vi.waitFor(() => expect(f.render().confirm?.disabled).toBe(false));
  expect(read).toHaveBeenCalledExactlyOnceWith(item);
  expect(edit).toHaveBeenCalledTimes(1);
  expect(f.render().field('summary')?.value).toBe('Retained synthetic draft');
});
it('confirmed edit performs independent persisted current read before allowing another edit', async () => {
  const f = fixture(item);
  f
    .render()
    .radio('MITIGATED')
    ?.onChange?.({ target: { value: 'MITIGATED' } });
  const receipt = {
    ...item,
    status: 'MITIGATED',
    mitigatedAt: '2026-12-25T13:00:00.123456789Z',
    updatedAt: '2026-12-25T13:00:00.123456789Z',
  };
  edit.mockResolvedValue({ success: 'Saved', incident: receipt });
  read.mockResolvedValue({
    incident: {
      ...receipt,
      mitigatedAt: '2026-12-25T13:00:00.123457Z',
      updatedAt: '2026-12-25T13:00:00.123457Z',
    },
  });
  await f.render().confirm?.onConfirm?.();
  expect(read).toHaveBeenCalledExactlyOnceWith(receipt);
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(edit).toHaveBeenCalledTimes(1);
});
