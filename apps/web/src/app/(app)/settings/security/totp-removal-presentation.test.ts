import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';

const origin = 'https://fixture.test/settings/security';
const output = ts.transpileModule(
  readFileSync(new URL('./TotpPanel.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'TotpPanel.tsx',
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;

type Totp = typeof import('./TotpPanel').TotpPanel;
type Result = {
  ok: boolean;
  error?: string;
  code?: string;
  codes?: string[];
  enrolment?: { provisioningUri: string; secret: string; issuer: string };
};
type HookEffect = { deps: unknown[]; cleanup?: () => void };
type Clickable = {
  children?: ReactNode;
  onClick?: () => void;
  onDone?: () => void;
  onChange?: (event: { target: { value: string } }) => void;
};

function nodes(node: ReactNode): ReactElement<Clickable>[] {
  if (!isValidElement<Clickable>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(nodes)];
}

function fixture() {
  const writes = vi.fn<() => Promise<Result>>();
  const confirm = vi.fn<(userId: string, binding: string, code: string) => Promise<Result>>();
  const start = vi.fn<() => Promise<Result>>().mockResolvedValue({
    ok: true,
    enrolment: {
      provisioningUri: 'otpauth://totp/Fixture',
      secret: 'SYNTHETIC',
      issuer: 'Fixture',
    },
  });
  const regenerate = vi.fn<() => Promise<Result>>();
  const refresh = vi.fn();
  const location = { href: origin, reload: vi.fn() };
  const slots: unknown[] = [];
  const effects = new Map<number, HookEffect>();
  const queued: (() => void)[] = [];
  let completion: Promise<void> | undefined;
  let cursor = 0;
  const recoveryPanel = () => jsx('p', { children: 'fixture one-time codes' });
  const deps: Record<string, unknown> = {
    react: {
      useState: (initial: unknown) => {
        const id = cursor++;
        if (!(id in slots)) slots[id] = initial;
        return [slots[id], (value: unknown) => (slots[id] = value)];
      },
      useRef: (initial: unknown) => {
        const id = cursor++;
        if (!(id in slots)) slots[id] = { current: initial };
        return slots[id];
      },
      useEffect: (effect: () => (() => void) | undefined, dependencies: unknown[]) => {
        const id = cursor++;
        const previous = effects.get(id);
        if (previous && dependencies.every((value, pos) => Object.is(value, previous.deps[pos]))) {
          return;
        }
        queued.push(() => {
          previous?.cleanup?.();
          const cleanup = effect();
          effects.set(id, { deps: dependencies, ...(cleanup ? { cleanup } : {}) });
        });
      },
      useTransition: () => [
        false,
        (run: () => Promise<void>) => {
          completion = run();
        },
      ],
    },
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/navigation': { useRouter: () => ({ refresh }) },
    '@/i18n/client': { useT: () => (key: string) => key },
    './security-actions': {
      removeTotp: writes,
      confirmTotp: confirm,
      beginTotp: start,
      regenerateRecoveryCodes: regenerate,
    },
    './RecoveryCodes': { RecoveryCodes: recoveryPanel },
    './QrCode': { QrCode: () => null },
    './useStepUp': {
      useStepUp: () => ({ guard: (run: () => Promise<Result>) => run(), prompt: null }),
    },
  };
  const exports = {} as { TotpPanel: Totp };
  const load = compileFunction(output, ['exports', 'require', 'window']) as (
    exports: { TotpPanel: Totp },
    find: (name: string) => unknown,
    browser: { location: typeof location },
  ) => void;
  load(exports, (name) => deps[name], { location });

  function render(enrolled: boolean) {
    cursor = 0;
    const tree = exports.TotpPanel({
      userId: 'fixture-owner',
      binding: 'fixture-binding',
      enrolled,
      recoveryCodesRemaining: 0,
      factors: { code: enrolled, passkey: false },
    });
    for (const run of queued.splice(0)) run();
    return tree;
  }

  function removal() {
    const button = nodes(render(true)).find(
      (item) =>
        item.type === 'button' && renderToStaticMarkup(item).includes('security.totp.turnOff'),
    );
    if (!button?.props.onClick) throw Error('The enrolled view must contain its removal button');
    return button.props.onClick;
  }

  function button(key: string, enrolled = false) {
    const match = nodes(render(enrolled)).find(
      (item) => item.type === 'button' && renderToStaticMarkup(item).includes(key),
    );
    if (!match?.props.onClick) throw Error('Missing expected button: ' + key);
    return match.props.onClick;
  }

  async function enterConfirmation() {
    button('security.totp.setUp')();
    await completion;
    const input = nodes(render(false)).find((item) => item.type === 'input');
    if (!input?.props.onChange) throw Error('Missing authenticator input');
    input.props.onChange({ target: { value: '123456' } });
    return button('security.totp.turnOn');
  }

  return {
    removal,
    confirm,
    start,
    regenerate,
    button,
    enterConfirmation,
    html: (enrolled: boolean) => renderToStaticMarkup(render(enrolled)),
    location,
    writes,
    refresh,
    completed: () => completion,
    acknowledge: (enrolled: boolean) => {
      const child = nodes(render(enrolled)).find((item) => item.type === recoveryPanel);
      if (!child?.props.onDone) throw Error('Missing one-time code acknowledgement');
      return child.props.onDone;
    },
    detach: () => {
      for (const entry of effects.values()) entry.cleanup?.();
      effects.clear();
    },
  };
}

function deferred() {
  let settle!: (result: Result) => void;
  const promise = new Promise<Result>((resolve) => (settle = resolve));
  return { promise, settle };
}

it('after explicit success, reloads the still-stale original document once without a duplicate write', async () => {
  const test = fixture();
  const result = deferred();
  test.writes.mockReturnValue(result.promise);
  const click = test.removal();
  click();
  click();
  expect(test.writes).toHaveBeenCalledTimes(1);
  expect(test.html(true)).toContain('security.totp.turnOff');
  expect(test.location.reload).not.toHaveBeenCalled();

  result.settle({ ok: true });
  await test.completed();
  expect(test.html(true)).toContain('security.totp.removed');
  expect(test.html(true)).not.toContain('security.totp.setUp');
  expect(test.location.reload).toHaveBeenCalledTimes(1);
  expect(test.refresh).not.toHaveBeenCalled();

  click();
  test.html(true);
  expect(test.writes).toHaveBeenCalledTimes(1);
  expect(test.location.reload).toHaveBeenCalledTimes(1);
});

it('does not navigate when an already-fresh authoritative response says off', async () => {
  const test = fixture();
  test.writes.mockResolvedValue({ ok: true });
  test.removal()();
  await test.completed();
  expect(test.html(false)).toContain('security.totp.setUp');
  expect(test.location.reload).not.toHaveBeenCalled();
  expect(test.refresh).not.toHaveBeenCalled();
});

it.each(['new URL', 'detached view'])(
  'cannot navigate from a stale receipt after %s',
  async (how) => {
    const test = fixture();
    const result = deferred();
    test.writes.mockReturnValue(result.promise);
    test.removal()();
    if (how === 'new URL') test.location.href = origin + '?another=1#different';
    else test.detach();
    result.settle({ ok: true });
    await test.completed();
    test.html(true);
    expect(test.location.reload).not.toHaveBeenCalled();
    expect(test.refresh).not.toHaveBeenCalled();
  },
);

it('surfaces a server refusal in the enrolled panel, without navigating or synthesising off', async () => {
  const test = fixture();
  test.writes.mockResolvedValue({ ok: false, error: 'Fixture request refused.' });
  test.removal()();
  await test.completed();
  expect(test.html(true)).toContain('Fixture request refused.');
  expect(test.html(true)).toContain('security.totp.turnOff');
  expect(test.html(true)).not.toContain('security.totp.setUp');
  expect(test.location.reload).not.toHaveBeenCalled();
  expect(test.refresh).not.toHaveBeenCalled();
});

it.each(['unverified receipt', 'interrupted action'])(
  'hides the old setup and requires a deliberate reload after %s',
  async (outcome) => {
    const test = fixture();
    const click = await test.enterConfirmation();
    if (outcome === 'unverified receipt') {
      test.confirm.mockResolvedValue({ ok: false, code: 'TOTP_CONFIRM_UNCONFIRMED' });
    } else {
      test.confirm.mockRejectedValue(new Error('response interrupted'));
    }
    click();
    click();
    await test.completed();
    click();
    expect(test.confirm).toHaveBeenCalledExactlyOnceWith(
      'fixture-owner',
      'fixture-binding',
      '123456',
    );
    const html = test.html(false);
    expect(html).toContain('security.totp.enrolmentUnconfirmed');
    expect(html).not.toContain('security.totp.turnOn');
    expect(html).not.toContain('security.totp.setUp');
    expect(html).not.toContain('fixture one-time codes');
    expect(test.location.reload).not.toHaveBeenCalled();
    test.button('security.totp.reloadSettings')();
    expect(test.location.reload).toHaveBeenCalledOnce();
  },
);

it('allows a fresh confirmation only after the native handler explicitly rejected the code', async () => {
  const test = fixture();
  const click = await test.enterConfirmation();
  test.confirm
    .mockResolvedValueOnce({ ok: false, code: 'OTP_INVALID' })
    .mockResolvedValueOnce({ ok: true, codes: ['fixture'] });
  click();
  await test.completed();
  expect(test.html(false)).toContain('security.totp.mismatch');
  expect(test.html(false)).toContain('security.totp.turnOn');
  test.button('security.totp.turnOn')();
  await test.completed();
  expect(test.confirm).toHaveBeenCalledTimes(2);
  expect(test.html(false)).toContain('fixture one-time codes');
  expect(test.location.reload).not.toHaveBeenCalled();
});

it('does not show a seed after the owning panel detached; repeated click sent once', async () => {
  const test = fixture();
  const result = deferred();
  test.start.mockReturnValue(result.promise);
  const click = test.button('security.totp.setUp');
  click();
  click();
  test.detach();
  result.settle({
    ok: true,
    enrolment: {
      provisioningUri: 'otpauth://totp/Fixture',
      secret: 'SYNTHETIC',
      issuer: 'Fixture',
    },
  });
  await test.completed();
  expect(test.start).toHaveBeenCalledOnce();
  expect(test.html(false)).not.toContain('SYNT HETI C');
  expect(test.html(false)).not.toContain('security.totp.setupKey');
});

it('does not expose late recovery codes when the originating panel is retired', async () => {
  const test = fixture();
  const result = deferred();
  test.regenerate.mockReturnValue(result.promise);
  const click = test.button('security.totp.newCodes', true);
  click();
  click();
  test.detach();
  result.settle({ ok: true, codes: ['fixture'] });
  await test.completed();
  expect(test.regenerate).toHaveBeenCalledOnce();
  expect(test.html(true)).not.toContain('fixture one-time codes');
});

it('requires deliberate reload after uncertain recovery rotation, not an automatic repeat', async () => {
  const test = fixture();
  test.regenerate.mockResolvedValue({ ok: false, code: 'TOTP_MUTATION_UNCONFIRMED' });
  const click = test.button('security.totp.newCodes', true);
  click();
  await test.completed();
  click();
  expect(test.regenerate).toHaveBeenCalledOnce();
  expect(test.html(true)).toContain('security.totp.changeUnconfirmed');
  expect(test.html(true)).not.toContain('fixture one-time codes');
});

it.each([false, true])(
  'one-time receipt stays until explicit acknowledgement then reloads once (regenerate=%s)',
  async (enrolled) => {
    const t = fixture();
    if (enrolled) {
      t.regenerate.mockResolvedValue({ ok: true, codes: ['fixture'] });
      t.button('security.totp.newCodes', true)();
    } else {
      const click = await t.enterConfirmation();
      t.confirm.mockResolvedValue({ ok: true, codes: ['fixture'] });
      click();
    }
    await t.completed();
    expect(t.html(enrolled)).toContain('fixture one-time codes');
    expect(t.location.reload).not.toHaveBeenCalled();
    const acknowledge = t.acknowledge(enrolled);
    acknowledge();
    acknowledge();
    expect(t.location.reload).toHaveBeenCalledTimes(1);
    expect(t.refresh).not.toHaveBeenCalled();
    expect(t.html(enrolled)).not.toContain('fixture one-time codes');
    expect(t.html(enrolled)).not.toContain('security.totp.setUp');
    expect(t.html(enrolled)).not.toContain('security.totp.newCodes');
    expect(t.html(enrolled)).toContain('security.totp.reloadSettings');
  },
);
it('a stale one-time acknowledgement cannot navigate a replaced document', async () => {
  const t = fixture();
  t.regenerate.mockResolvedValue({ ok: true, codes: ['fixture'] });
  t.button('security.totp.newCodes', true)();
  await t.completed();
  const acknowledge = t.acknowledge(true);
  t.location.href = origin + '?different';
  acknowledge();
  expect(t.location.reload).not.toHaveBeenCalled();
  t.detach();
  acknowledge();
  expect(t.location.reload).not.toHaveBeenCalled();
});
