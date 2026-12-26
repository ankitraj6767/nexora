import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { beforeEach, expect, it, vi } from 'vitest';
import { validOnboarding } from '@/lib/onboarding';

const scope = { userId: 'owner', binding: 'session' };
const api =
  vi.fn<(route: string, options: { onHeaders: (headers: Headers) => void }) => Promise<unknown>>();
const proof = vi.fn();
const source = ts.transpileModule(
  readFileSync(new URL('./OnboardingAdvance.tsx', import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } },
).outputText;
const exports = {} as typeof import('./OnboardingAdvance');
const deps: Record<string, unknown> = {
  'react/jsx-runtime': { Fragment, jsx, jsxs },
  '@/lib/onboarding': { validOnboarding },
  '@/lib/api': { api },
  '@/i18n/server': { getT: () => Promise.resolve((key: string) => key) },
  '../settings/own-list-scope': { ownListScope: () => Promise.resolve(scope) },
  '../settings/security/step-up-actions': { verifyCurrentStepUpScope: proof },
  './OnboardingAdvanceClient': {
    OnboardingAdvanceClient: () => jsx('button', { children: 'Finish' }),
  },
};
const load = compileFunction(source, ['exports', 'require']) as (
  table: typeof exports,
  find: (name: string) => unknown,
) => void;
load(exports, (name) => {
  if (!(name in deps)) throw Error('Unknown dependency ' + name);
  return deps[name];
});
const complete = {
  state: 'COMPLETED',
  currentStep: 15,
  completedSteps: [1],
  skippedSteps: [],
  newlyCompleted: false,
};
function response(value: unknown) {
  return (_route: string, options: { onHeaders: (headers: Headers) => void }) => {
    options.onHeaders(new Headers({ 'content-type': 'application/json' }));
    return Promise.resolve(value);
  };
}
const render = async () =>
  renderToStaticMarkup(
    await exports.OnboardingAdvance({
      step: 'done',
      label: 'Go to feed',
      className: 'nx-btn-primary',
    }),
  );
beforeEach(() => {
  vi.resetAllMocks();
  proof.mockResolvedValue({ ok: true });
});
it('exact own already completed review offers only read-only feed link without POST', async () => {
  api.mockImplementationOnce(response(complete));
  const html = await render();
  expect(html).toContain('href="/feed"');
  expect(html).not.toContain('<button');
  expect(api).toHaveBeenCalledExactlyOnceWith(
    '/api/v1/users/me/onboarding',
    expect.objectContaining({ expectedStatus: 200, noRetry: true, rejectRedirect: true }),
  );
});
it('unfinished native guide retains explicit Finish; unavailable or stale owner read cannot navigate', async () => {
  api.mockImplementationOnce(response({ ...complete, state: 'IN_PROGRESS', currentStep: 14 }));
  expect(await render()).toContain('>Finish</button>');
  api.mockRejectedValueOnce(new Error('Unavailable'));
  expect(await render()).toContain('onboarding.reviewGuide');
  api.mockImplementationOnce(response(complete));
  proof.mockResolvedValueOnce({ ok: false });
  const stale = await render();
  expect(stale).not.toContain('href="/feed"');
  expect(stale).not.toContain('<button');
});
