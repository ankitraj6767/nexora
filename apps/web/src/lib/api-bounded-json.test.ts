import { afterEach, expect, it, vi } from 'vitest';
import { api } from './api';

vi.mock('./session', () => ({
  getAccessToken: vi.fn(() => Promise.resolve('fixture-session')),
  getRefreshToken: vi.fn(),
  setSession: vi.fn(),
  clearSession: vi.fn(),
  toSessionTokens: vi.fn(),
}));

afterEach(() => vi.unstubAllGlobals());

const options = {
  expectedStatus: 200,
  noRetry: true,
  boundedJsonBytes: 32,
  rejectRedirect: true,
};
const json = 'application/json; charset=utf-8';

function serve(response: Response) {
  const fetch = vi.fn().mockResolvedValueOnce(response);
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

it('streams a complete UTF-8 JSON reply without a second body read or retry', async () => {
  const content = new TextEncoder().encode('{"a":"é"}');
  const stream = new ReadableStream({
    start(controller) {
      const split = content.length - 3;
      controller.enqueue(content.subarray(0, split));
      controller.enqueue(content.subarray(split));
      controller.close();
    },
  });
  const response = new Response(stream, {
    headers: { 'Content-Type': json, 'Content-Length': String(content.length) },
  });
  const text = vi.spyOn(response, 'text');
  const fetch = serve(response);
  await expect(api('/fixture', options)).resolves.toEqual({ a: 'é' });
  expect(text).not.toHaveBeenCalled();
  expect(stream.locked).toBe(false);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it.each([
  { type: 'text/html', length: '7' },
  { type: json, length: '35' },
  { type: json, length: 'bad' },
])(
  'rejects unsafe media or declared length before locking the body (%j)',
  async ({ type, length }) => {
    const response = new Response('{}', {
      headers: { 'Content-Type': type, 'Content-Length': length },
    });
    const body = response.body!;
    const lock = vi.spyOn(body, 'getReader');
    const cancel = vi.spyOn(body, 'cancel');
    serve(response);
    await expect(api('/fixture', options)).rejects.toMatchObject({
      message: 'Response could not be confirmed',
    });
    expect(lock).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalledTimes(1);
  },
);

it('rejects a plain reply whose actual byte length contradicts its declaration', async () => {
  const response = new Response('{}', {
    headers: { 'Content-Type': json, 'Content-Length': '1' },
  });
  serve(response);
  await expect(api('/fixture', options)).rejects.toMatchObject({
    message: 'Response could not be confirmed',
  });
  expect(response.body?.locked).toBe(false);
});

it('bounds oversized chunks with no Content-Length and cancels/releases the body', async () => {
  const cancel = vi.fn();
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode('{"a":"'));
      controller.enqueue(encoder.encode('x'.repeat(32)));
    },
    cancel,
  });
  serve(new Response(stream, { headers: { 'Content-Type': json } }));
  await expect(api('/fixture', options)).rejects.toMatchObject({
    message: 'Response could not be confirmed',
  });
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(stream.locked).toBe(false);
});

it('releases a body reader when the authorized request is aborted', async () => {
  const abort = new AbortController();
  const stream = new ReadableStream({
    start(controller) {
      abort.signal.addEventListener('abort', () =>
        controller.error(new DOMException('fixture', 'AbortError')),
      );
    },
  });
  const fetch = serve(new Response(stream, { headers: { 'Content-Type': json } }));
  const result = api('/fixture', { ...options, signal: abort.signal });
  await vi.waitFor(() => expect(stream.locked).toBe(true));
  abort.abort();
  await expect(result).rejects.toMatchObject({ message: 'Response could not be confirmed' });
  expect(stream.locked).toBe(false);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('does not consume an error body or refresh an unauthorized read', async () => {
  const response = Response.json({ error: { message: 'synthetic details' } }, { status: 401 });
  const consume = vi.spyOn(response, 'json');
  const fetch = serve(response);
  await expect(api('/fixture', options)).rejects.toMatchObject({
    status: 401,
    message: 'Response could not be confirmed',
  });
  expect(consume).not.toHaveBeenCalled();
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('preserves normal default behavior for prior callers', async () => {
  const response = Response.json({ old: 'x'.repeat(64) });
  const consume = vi.spyOn(response, 'text');
  serve(response);
  await expect(api('/fixture')).resolves.toEqual({ old: 'x'.repeat(64) });
  expect(consume).toHaveBeenCalledTimes(1);
});
