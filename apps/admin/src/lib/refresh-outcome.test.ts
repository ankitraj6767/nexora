import { expect, it } from 'vitest';
import { readRefreshOutcome } from './refresh-outcome';

it('accepts only a complete 200 credential pair', async () => {
  await expect(
    readRefreshOutcome(Response.json({ accessToken: 'new-access', refreshToken: 'new-refresh' })),
  ).resolves.toEqual({
    kind: 'refreshed',
    tokens: { accessToken: 'new-access', refreshToken: 'new-refresh' },
  });
  for (const response of [
    Response.json({ accessToken: 'new-access' }),
    Response.json({ accessToken: '', refreshToken: 'new-refresh' }),
    Response.json({ accessToken: 123, refreshToken: 'new-refresh' }),
    Response.json({ accessToken: 'new-access', refreshToken: 'new-refresh' }, { status: 201 }),
    new Response(null, { status: 204 }),
    new Response('intermediary response', { status: 200 }),
  ]) {
    await expect(readRefreshOutcome(response)).resolves.toEqual({ kind: 'unavailable' });
  }
});

it('requires a native revocation refusal, never a generic upstream status', async () => {
  await expect(
    readRefreshOutcome(Response.json({ error: { code: 'SESSION_REVOKED' } }, { status: 401 })),
  ).resolves.toEqual({ kind: 'revoked' });
  for (const response of [
    new Response('invalid proxy session', { status: 401 }),
    Response.json({ error: { code: 'UNAUTHENTICATED' } }, { status: 401 }),
    Response.json({ error: { code: 'SESSION_REVOKED' } }, { status: 429 }),
    Response.json({ error: { code: 'SESSION_REVOKED' } }, { status: 503 }),
  ]) {
    await expect(readRefreshOutcome(response)).resolves.toEqual({ kind: 'unavailable' });
  }
});
