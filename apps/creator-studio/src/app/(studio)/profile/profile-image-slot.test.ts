import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactNode, type ReactElement } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
type Component = typeof import('./ProfileImageSlot').ProfileImageSlot;
type Props = {
  children?: ReactNode;
  type?: string;
  role?: string;
  src?: string;
  onClick?: () => void;
  onChange?: (event: { target: { files: File[]; value: string } }) => void;
};
const old = '00000000-0000-4000-8000-000000000001',
  fresh = '00000000-0000-4000-8000-000000000002',
  owner = '00000000-0000-4000-8000-000000000003';
const oldUrl = 'https://storage.example.test/old',
  newUrl = 'https://storage.example.test/new';
const ticket = vi.fn(),
  complete = vi.fn(),
  readAsset = vi.fn(),
  attach = vi.fn(),
  remove = vi.fn(),
  readCurrent = vi.fn(),
  put = vi.fn();
const js = ts.transpileModule(
  readFileSync(new URL('./ProfileImageSlot.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'ProfileImageSlot.tsx',
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
const load = compileFunction(js, ['exports', 'require']) as (
  exports: { ProfileImageSlot: Component },
  dependency: (name: string) => unknown,
) => void;
function elements(node: ReactNode): ReactElement<Props>[] {
  if (!isValidElement<Props>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(elements)];
}
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
function fixture() {
  const hooks: unknown[] = [];
  let at = 0;
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    './actions': {
      requestImageTicket: ticket,
      completeProfileImage: complete,
      readProfileImageAsset: readAsset,
      attachProfileImage: attach,
      removeProfileImage: remove,
      readProfileImage: readCurrent,
    },
    react: {
      useState: (initial: unknown) => {
        const slot = at++;
        if (!(slot in hooks)) hooks[slot] = initial;
        return [
          hooks[slot],
          (v: unknown) => {
            hooks[slot] = v;
          },
        ];
      },
      useRef: (initial: unknown) => {
        const slot = at++;
        if (!(slot in hooks)) hooks[slot] = { current: initial };
        return hooks[slot];
      },
    },
  };
  const compiled = {} as { ProfileImageSlot: Component };
  load(compiled, (name) => {
    if (!(name in deps)) throw new Error(name);
    return deps[name];
  });
  function render() {
    at = 0;
    const nodes = elements(
      compiled.ProfileImageSlot({
        ownerId: owner,
        slot: 'avatar',
        initialAssetId: old,
        currentUrl: oldUrl,
        processing: false,
      }),
    );
    return {
      choose: (file: File) =>
        nodes
          .find((n) => n.props.type === 'file')
          ?.props.onChange?.({ target: { files: [file], value: 'fixture' } }),
      click: (label: string) => {
        const fn = nodes.find((n) => n.type === 'button' && n.props.children === label)?.props
          .onClick;
        if (!fn) throw new Error(label);
        fn();
      },
      hasButton: (label: string) =>
        nodes.some((n) => n.type === 'button' && n.props.children === label),
      image: nodes.find((n) => n.type === 'img')?.props.src,
      status: nodes.find((n) => n.props.role === 'status')?.props.children,
    };
  }
  return { render };
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('fetch', put);
});
afterEach(() => vi.unstubAllGlobals());
const file = new File(['synthetic'], 'fixture.png', { type: 'image/png' });
function uploadFixture() {
  ticket.mockResolvedValue({ ticket: { assetId: fresh, url: newUrl, method: 'PUT', headers: {} } });
  put.mockResolvedValue({ ok: true });
  complete.mockResolvedValue({ asset: { assetId: fresh, status: 'UPLOADED' } });
}
it('keeps old avatar through uploaded and ready states, explicitly attaches only after READY', async () => {
  const view = fixture();
  uploadFixture();
  view.render().choose(file);
  await settle();
  expect(view.render().image).toBe(oldUrl);
  expect(view.render().hasButton('Use this image')).toBe(false);
  expect(attach).not.toHaveBeenCalled();
  readAsset.mockResolvedValue({ asset: { assetId: fresh, status: 'READY' } });
  view.render().click('Check image readiness');
  await settle();
  expect(view.render().image).toBe(oldUrl);
  expect(attach).not.toHaveBeenCalled();
  attach.mockResolvedValue({
    image: { userId: owner, assetId: fresh, status: 'READY', kind: 'IMAGE', url: newUrl },
  });
  const ready = view.render();
  ready.click('Use this image');
  ready.click('Use this image');
  await settle();
  expect(attach).toHaveBeenCalledExactlyOnceWith(owner, 'avatar', fresh, old);
  expect(ticket).toHaveBeenCalledExactlyOnceWith(owner, file.type, file.size);
  expect(complete).toHaveBeenCalledExactlyOnceWith(owner, fresh);
  expect(readAsset).toHaveBeenCalledExactlyOnceWith(owner, fresh);
  expect(view.render().image).toBe(newUrl);
  expect(view.render().status).toBe('Profile photo updated.');
});
it('uncertain attachment preserves old image and uses separate own readback, no automatic retry', async () => {
  const view = fixture();
  uploadFixture();
  view.render().choose(file);
  await settle();
  readAsset.mockResolvedValue({ asset: { assetId: fresh, status: 'READY' } });
  view.render().click('Check image readiness');
  await settle();
  attach.mockRejectedValue(Error('transport'));
  view.render().click('Use this image');
  await settle();
  expect(view.render().image).toBe(oldUrl);
  expect(view.render().hasButton('Use this image')).toBe(false);
  readCurrent.mockResolvedValue({
    image: { userId: owner, assetId: fresh, status: 'READY', kind: 'IMAGE', url: newUrl },
  });
  view.render().click('Check current profile image');
  await settle();
  expect(view.render().image).toBe(newUrl);
  expect(attach).toHaveBeenCalledTimes(1);
  expect(readCurrent).toHaveBeenCalledExactlyOnceWith(owner, 'avatar');
});
it('failing processing never attaches and leaves old photo visible', async () => {
  const view = fixture();
  uploadFixture();
  view.render().choose(file);
  await settle();
  readAsset.mockResolvedValue({ asset: { assetId: fresh, status: 'REJECTED' } });
  view.render().click('Check image readiness');
  await settle();
  expect(view.render().image).toBe(oldUrl);
  expect(view.render().hasButton('Use this image')).toBe(false);
  expect(attach).not.toHaveBeenCalled();
});

it('mismatched profile receipt does not replace the previous image or accept wrong-account readback', async () => {
  const view = fixture();
  uploadFixture();
  view.render().choose(file);
  await settle();
  readAsset.mockResolvedValue({ asset: { assetId: fresh, status: 'READY' } });
  view.render().click('Check image readiness');
  await settle();
  const wrong = {
    image: { userId: old, assetId: fresh, status: 'READY', kind: 'IMAGE', url: newUrl },
  };
  attach.mockResolvedValue(wrong);
  view.render().click('Use this image');
  await settle();
  expect(view.render().image).toBe(oldUrl);
  expect(view.render().status).not.toBe('Profile photo updated.');
  readCurrent.mockResolvedValue(wrong);
  view.render().click('Check current profile image');
  await settle();
  expect(view.render().image).toBe(oldUrl);
  expect(attach).toHaveBeenCalledExactlyOnceWith(owner, 'avatar', fresh, old);
});
