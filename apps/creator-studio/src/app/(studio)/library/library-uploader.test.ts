import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as validators from './upload-receipt';

type Component = typeof import('./LibraryUploader').LibraryUploader;
type Props = {
  children?: ReactNode;
  type?: string;
  role?: string;
  disabled?: boolean;
  onClick?: () => Promise<void>;
  onChange?: (event: unknown) => void;
};
const OWNER = '00000000-0000-4000-8000-000000000009';
const ASSET = '00000000-0000-4000-8000-000000000001';
const ticket = {
  assetId: ASSET,
  url: 'https://storage.example.test/signed',
  method: 'PUT',
  headers: { 'Content-Type': 'image/png' },
};
const issue = vi.fn();
const finish = vi.fn();
const read = vi.fn();
const put = vi.fn();
const source = ts.transpileModule(
  readFileSync(new URL('./LibraryUploader.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'LibraryUploader.tsx',
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
const load = compileFunction(source, ['exports', 'require']) as (
  exports: { LibraryUploader: Component },
  dependency: (name: string) => unknown,
) => void;
function elements(node: ReactNode): ReactElement<Props>[] {
  if (!isValidElement<Props>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(elements)];
}
function fixture() {
  let at = 0;
  const hooks: unknown[] = [];
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': { default: 'a' },
    './upload-actions': {
      issueLibraryUpload: issue,
      finishLibraryUpload: finish,
      readLibraryUpload: read,
    },
    './upload-receipt': validators,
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
  const compiled = {} as { LibraryUploader: Component };
  load(compiled, (name) => {
    if (!(name in deps)) throw new Error(name);
    return deps[name];
  });
  function render() {
    at = 0;
    const nodes = elements(compiled.LibraryUploader({ ownerId: OWNER }));
    return {
      choose: (file: File) =>
        nodes.find((n) => n.props.type === 'file')?.props.onChange?.({ target: { files: [file] } }),
      click: (label: string) => {
        const fn = nodes.find((n) => n.type === 'button' && n.props.children === label)?.props
          .onClick;
        if (!fn) throw new Error(label);
        return fn();
      },
      status: nodes.filter((n) => n.props.role === 'status').map((n) => n.props.children),
      errors: nodes.filter((n) => n.props.role === 'alert').map((n) => n.props.children),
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

it('uploads bytes only when explicitly requested, completes once, blocks duplicate click and reads READY without writes', async () => {
  const ui = fixture();
  ui.render().choose(file);
  expect(issue).not.toHaveBeenCalled();
  issue.mockResolvedValue({ ticket });
  put.mockResolvedValue({ ok: true });
  finish.mockResolvedValue({ upload: { assetId: ASSET, status: 'UPLOADED' } });
  const sameRender = ui.render();
  await Promise.all([sameRender.click('Upload to library'), sameRender.click('Upload to library')]);
  expect(issue).toHaveBeenCalledExactlyOnceWith(OWNER, file.type, file.size);
  const request = put.mock.calls[0]?.[1] as RequestInit;
  expect(request.signal).toBeInstanceOf(AbortSignal);
  expect(put).toHaveBeenCalledExactlyOnceWith(ticket.url, {
    method: 'PUT',
    headers: ticket.headers,
    body: file,
    credentials: 'omit',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
    signal: request.signal,
  });
  expect(finish).toHaveBeenCalledExactlyOnceWith(OWNER, ASSET);
  expect(ui.render().status).toContain(
    'Uploaded. Processing is underway; the file is not ready to attach yet.',
  );
  read.mockResolvedValue({ upload: { assetId: ASSET, status: 'READY' } });
  await ui.render().click('Check upload status');
  expect(read).toHaveBeenCalledExactlyOnceWith(OWNER, ASSET);
  expect(ui.render().status).toContain('Ready to use in a post. Nothing has been published.');
  expect(finish).toHaveBeenCalledTimes(1);
});
it('never confirms failed storage; preserves known attempt for status check', async () => {
  const ui = fixture();
  ui.render().choose(file);
  issue.mockResolvedValue({ ticket });
  put.mockResolvedValue({ ok: false });
  await ui.render().click('Upload to library');
  expect(finish).not.toHaveBeenCalled();
  expect(ui.render().errors).toContain(
    'Storage did not confirm the file. Check its status before trying again.',
  );
  read.mockResolvedValue({ upload: { assetId: ASSET, status: 'PENDING' } });
  await ui.render().click('Check upload status');
  expect(ui.render().status).toContain('The upload has not been confirmed yet.');
  expect(issue).toHaveBeenCalledTimes(1);
});
it('ambiguous completion retains same asset; readback resolves without second ticket or content write', async () => {
  const ui = fixture();
  ui.render().choose(file);
  issue.mockResolvedValue({ ticket });
  put.mockResolvedValue({ ok: true });
  finish.mockRejectedValue(Error('transport'));
  await ui.render().click('Upload to library');
  expect(ui.render().errors).toHaveLength(1);
  read.mockResolvedValue({ upload: { assetId: ASSET, status: 'READY' } });
  await ui.render().click('Check upload status');
  expect(ui.render().status).toContain('Ready to use in a post. Nothing has been published.');
  expect(issue).toHaveBeenCalledTimes(1);
  expect(put).toHaveBeenCalledTimes(1);
  expect(finish).toHaveBeenCalledTimes(1);
});

it('unconfirmed initiating actor keeps local file and never sends bytes or completion', async () => {
  const ui = fixture();
  ui.render().choose(file);
  issue.mockResolvedValueOnce({
    error:
      'The upload belongs to a different or unconfirmed account. Review your session before continuing.',
  });
  await ui.render().click('Upload to library');
  expect(put).not.toHaveBeenCalled();
  expect(finish).not.toHaveBeenCalled();
  expect(ui.render().errors).toHaveLength(1);
  // Explicit retry uses the very same original owner and selected bytes, not the current session silently.
  issue.mockResolvedValueOnce({
    error: 'The upload belongs to a different or unconfirmed account.',
  });
  await ui.render().click('Upload to library');
  expect(issue).toHaveBeenNthCalledWith(2, OWNER, file.type, file.size);
  expect(put).not.toHaveBeenCalled();
});

it.each([true, false])(
  'explicitly stops only the in-flight browser transfer and never completes even if storage settles successfully: %s',
  async (lateSuccess) => {
    const ui = fixture();
    ui.render().choose(file);
    issue.mockResolvedValue({ ticket });
    let settle: (() => void) | undefined;
    let signal: AbortSignal | undefined;
    put.mockImplementation((_url: string, options: RequestInit) => {
      signal = options.signal ?? undefined;
      return new Promise((resolve, reject) => {
        settle = () =>
          lateSuccess ? resolve({ ok: true }) : reject(new DOMException('Aborted', 'AbortError'));
      });
    });
    const inFlight = ui.render().click('Upload to library');
    await vi.waitFor(() => expect(put).toHaveBeenCalledTimes(1));
    expect(signal?.aborted).toBe(false);
    await ui.render().click('Cancel upload');
    expect(signal?.aborted).toBe(true);
    expect(ui.render().status).toContain('Stopping transfer…');
    if (!settle) throw Error('Transfer not started');
    settle();
    await inFlight;
    expect(ui.render().errors).toContain(
      'Transfer stopped. Storage may already have received the file. Check its status before trying again.',
    );
    expect(finish).not.toHaveBeenCalled();
    expect(() => ui.render().click('Finish upload')).toThrow('Finish upload');
    read.mockResolvedValue({ upload: { assetId: ASSET, status: 'PENDING' } });
    await ui.render().click('Check upload status');
    expect(read).toHaveBeenCalledExactlyOnceWith(OWNER, ASSET);
    expect(ui.render().status).toContain('The upload has not been confirmed yet.');
    expect(issue).toHaveBeenCalledTimes(1);
    expect(put).toHaveBeenCalledTimes(1);
    expect(finish).not.toHaveBeenCalled();
  },
);
