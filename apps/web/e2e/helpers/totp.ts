import { createHmac } from 'node:crypto';

/**
 * RFC 6238 TOTP, for driving the second-factor step the way an authenticator app does.
 *
 * Computed from the provisioning URI the API returns at enrolment, so the test holds exactly what a user's
 * phone would hold and nothing more — there is no server-side shortcut for producing a valid code.
 */

function base32Decode(input: string): Buffer {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const clean = input.replace(/=+$/, '').replace(/\s/g, '').toUpperCase();
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const char of clean) {
    const index = alphabet.indexOf(char);
    if (index < 0) {
      throw new Error(`not base32: ${char}`);
    }
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export interface TotpParameters {
  secret: string;
  digits: number;
  period: number;
  algorithm: 'sha1' | 'sha256' | 'sha512';
}

export function parseProvisioningUri(uri: string): TotpParameters {
  const url = new URL(uri);
  const secret = url.searchParams.get('secret');
  if (!secret) {
    throw new Error(`no secret in ${uri}`);
  }
  const algorithm = (url.searchParams.get('algorithm') ?? 'SHA1').toLowerCase();
  return {
    secret,
    digits: Number(url.searchParams.get('digits') ?? 6),
    period: Number(url.searchParams.get('period') ?? 30),
    algorithm: algorithm === 'sha256' || algorithm === 'sha512' ? algorithm : 'sha1',
  };
}

/** The code for `at` (default now). */
export function totp(parameters: TotpParameters, at: number = Date.now()): string {
  const counter = Math.floor(at / 1000 / parameters.period);
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const hmac = createHmac(parameters.algorithm, base32Decode(parameters.secret))
    .update(message)
    .digest();
  const offset = (hmac[hmac.length - 1] ?? 0) & 0x0f;
  const binary =
    (((hmac[offset] ?? 0) & 0x7f) << 24) |
    ((hmac[offset + 1] ?? 0) << 16) |
    ((hmac[offset + 2] ?? 0) << 8) |
    (hmac[offset + 3] ?? 0);
  return String(binary % 10 ** parameters.digits).padStart(parameters.digits, '0');
}
