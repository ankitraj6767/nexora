import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import * as jsxRuntime from 'react/jsx-runtime';
import ts from 'typescript';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PhoneStatus } from './PhonePanel';

type Result = { ok: boolean; error?: string; code?: string };
const inert = {
  slots: [] as unknown[],
  index: 0,
  completion: undefined as Promise<void> | undefined,
  remove: vi.fn<(password: string | undefined) => Promise<Result>>(),
};

// Exercise the actual PhonePanel event callbacks and rendered markup. React routing, network and
// framework scheduler behavior are outside this fixture; the server's status prop is controlled.
const { outputText } = ts.transpileModule(
  readFileSync(new URL('./PhonePanel.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'PhonePanel.tsx',
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  },
);
const dependencies: Record<string, unknown> = {
  react: {
    useState: (initial: unknown) => {
      const slot = inert.index++;
      if (!(slot in inert.slots)) inert.slots[slot] = initial;
      return [
        inert.slots[slot],
        (value: unknown) => {
          inert.slots[slot] = value;
        },
      ];
    },
    useTransition: () => [
      false,
      (action: () => Promise<void>) => {
        inert.completion = action();
      },
    ],
  },
  'react/jsx-runtime': jsxRuntime,
  '@/i18n/client': { useT: () => (key: string) => key },
  './security-actions': { removePhone: inert.remove },
  './useStepUp': {
    useStepUp: () => ({ guard: (action: () => Promise<Result>) => action(), prompt: null }),
  },
};
const compiled: Partial<typeof import('./PhonePanel')> = {};
const loadPanel = compileFunction(outputText, ['require', 'exports'], {
  filename: 'PhonePanel.tsx',
}) as (dependency: (key: string) => unknown, exports: typeof compiled) => void;
loadPanel((key: string) => {
  if (!(key in dependencies)) throw Error('Unexpected PhonePanel test dependency');
  return dependencies[key];
}, compiled);
function component(exports: typeof compiled) {
  if (!exports.PhonePanel) throw Error('PhonePanel export required');
  return exports.PhonePanel;
}
const PhonePanel = component(compiled);

const serverStatus: PhoneStatus = {
  available: true,
  number: 'Synthetic masked account number',
  lastDigits: '00',
  confirmWith: 'password',
  allowedPrefixes: [],
};

type Clickable = { children?: ReactNode; onClick?: () => void };
function elements(node: ReactNode): ReactElement<Clickable>[] {
  if (!isValidElement<Clickable>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(elements)];
}
function panel(status = serverStatus) {
  inert.index = 0;
  return PhonePanel({ status, factors: { code: false, passkey: false } });
}
function html(status = serverStatus) {
  return renderToStaticMarkup(panel(status));
}
function click(label: string, status = serverStatus) {
  const button = elements(panel(status)).find(
    (node) => node.type === 'button' && renderToStaticMarkup(node).includes(label),
  );
  expect(button?.props.onClick).toBeTypeOf('function');
  button?.props.onClick?.();
}
function startRemoval(status = serverStatus) {
  click('common.remove', status);
  click('security.phone.removeNumber', status);
}
function deferred() {
  let resolve: (result: Result) => void = () => {
    throw Error('No operation to settle');
  };
  const result = new Promise<Result>((finish) => {
    resolve = finish;
  });
  return { result, resolve };
}

beforeEach(() => {
  inert.index = 0;
  inert.slots.length = 0;
  inert.completion = undefined;
  inert.remove.mockReset();
});

describe('phone status after a confirmed removal', () => {
  it('shows removal and clears only the exact stale snapshot, never the pending request', async () => {
    const operation = deferred();
    inert.remove.mockReturnValue(operation.result);
    startRemoval();

    expect(html()).toContain('data-testid="phone-number"');
    expect(html()).not.toContain('security.phone.removed');
    operation.resolve({ ok: true });
    await inert.completion;

    const rendered = html();
    expect(inert.remove).toHaveBeenCalledExactlyOnceWith('');
    expect(rendered).toContain('security.phone.removed');
    expect(rendered).toContain('security.phone.add');
    expect(rendered).not.toContain('data-testid="phone-number"');
    expect(rendered).not.toContain('common.remove');

    const refreshed = html({ ...serverStatus, number: null, lastDigits: null });
    expect(refreshed).toContain('security.phone.removed');
    expect(refreshed).not.toContain('data-testid="phone-number"');

    // Masked text is not an identifier: authoritative same-looking replacement must be shown.
    const replacement = html({ ...serverStatus });
    expect(replacement).toContain('data-testid="phone-number"');
    expect(replacement).not.toContain('security.phone.removed');
  });

  it('retains the confirmed notice for a fresh response that omits nullable wire fields', async () => {
    const operation = deferred();
    inert.remove.mockReturnValue(operation.result);
    startRemoval();

    // The authenticated server response can omit both null fields (Jackson NON_NULL).
    const availableWithoutPhone = {
      available: true,
      confirmWith: 'password',
      allowedPrefixes: [],
    } satisfies PhoneStatus;
    expect(html(availableWithoutPhone)).not.toContain('security.phone.removed');

    operation.resolve({ ok: true });
    await inert.completion;

    const refreshed = html(availableWithoutPhone);
    expect(refreshed).toContain('security.phone.removed');
    expect(refreshed).toContain('security.phone.add');
    expect(refreshed).not.toContain('data-testid="phone-number"');

    // A new component visit has status but has not observed this operation's receipt.
    inert.slots.length = 0;
    expect(html(availableWithoutPhone)).not.toContain('security.phone.removed');
  });

  it.each(['VALIDATION_FAILED', 'STEP_UP_CANCELLED'])(
    'keeps the server status after %s',
    async (code) => {
      inert.remove.mockResolvedValue({ ok: false, code, error: 'synthetic rejection' });
      startRemoval();
      await inert.completion;
      expect(html()).toContain('data-testid="phone-number"');
      expect(html()).toContain('role="alert"');
      expect(html()).not.toContain('security.phone.removed');
    },
  );

  it('does not overwrite a newer server snapshot when the older action settles', async () => {
    const operation = deferred();
    inert.remove.mockReturnValue(operation.result);
    startRemoval();
    const newer = { ...serverStatus, number: 'Synthetic newer server-masked number' };
    expect(html(newer)).toContain('Synthetic newer server-masked number');
    operation.resolve({ ok: true });
    await inert.completion;
    expect(html(newer)).toContain('Synthetic newer server-masked number');
    expect(html(newer)).not.toContain('security.phone.removed');
  });
});
