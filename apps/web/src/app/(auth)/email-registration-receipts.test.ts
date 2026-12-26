import { expect, it } from 'vitest';
import {
  completeAuthJson,
  confirmedEmailPending,
  confirmedEmailSession,
} from './email-registration-receipts';
const pending = {
  channel: 'EMAIL',
  destinationHint: 'f*****e@Example.invalid',
  validForSeconds: 1800,
};
it('accepts only the native EMAIL challenge for the exact submitted destination mask and positive lifetime', () => {
  expect(confirmedEmailPending(pending, 'fixture@Example.invalid')).toBe(true);
  expect(
    confirmedEmailPending(
      { ...pending, destinationHint: '*@Example.invalid' },
      'a@Example.invalid',
    ),
  ).toBe(true);
  expect(
    confirmedEmailPending(
      { ...pending, destinationHint: '**@Example.invalid' },
      'ab@Example.invalid',
    ),
  ).toBe(true);
  for (const mismatch of [
    null,
    [],
    {},
    { ...pending, channel: 'SMS' },
    { ...pending, destinationHint: 'f*****e@Other.invalid' },
    { ...pending, validForSeconds: 0 },
    { ...pending, validForSeconds: 1.1 },
  ]) {
    expect(confirmedEmailPending(mismatch, 'fixture@Example.invalid')).toBe(false);
  }
});
const session = {
  tokenType: 'Bearer',
  accessToken: 'synthetic-access',
  refreshToken: 'synthetic-refresh',
  expiresIn: 900,
  accessTokenExpiresAt: '2027-01-01T00:15:00.123456789Z',
  refreshTokenExpiresAt: '2027-01-02T00:00:00Z',
  sessionId: '0195cbb9-ec7a-7501-b234-2ed90fd4c210',
};
it('accepts the complete flat native session receipt, not arbitrary success or partial token object', () => {
  expect(confirmedEmailSession(session)).toBe(true);
  for (const mismatch of [
    null,
    [],
    { tokens: session },
    { ...session, tokenType: 'other' },
    { ...session, accessToken: '' },
    { ...session, refreshToken: ' ' },
    { ...session, expiresIn: -1 },
    { ...session, accessTokenExpiresAt: 'invalid' },
    { ...session, refreshTokenExpiresAt: 0 },
    { ...session, sessionId: 'invalid' },
  ]) {
    expect(confirmedEmailSession(mismatch)).toBe(false);
  }
});
it('accepts complete native JSON and rejects partial/redirect-shaped bodies', () => {
  expect(completeAuthJson(new Headers({ 'content-type': 'application/json; charset=utf-8' }))).toBe(
    true,
  );
  expect(
    completeAuthJson(
      new Headers({ 'content-type': 'application/json', 'content-range': 'bytes 0-1/2' }),
    ),
  ).toBe(false);
  expect(completeAuthJson(new Headers({ 'content-type': 'text/html' }))).toBe(false);
  expect(completeAuthJson(new Headers())).toBe(false);
});
