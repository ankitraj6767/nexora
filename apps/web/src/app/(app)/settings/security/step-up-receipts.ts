import type { AssertionOptionsJSON } from '@/lib/webauthn-client';

function row(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function b64(value: unknown, max: number, exact?: number): value is string {
  if (
    typeof value !== 'string' ||
    !/^[A-Za-z0-9_-]+$/.test(value) ||
    value.length > Math.ceil((max * 4) / 3)
  )
    return false;
  const bytes = Buffer.from(value, 'base64url');
  return (
    bytes.length > 0 &&
    bytes.length <= max &&
    (exact === undefined || bytes.length === exact) &&
    bytes.toString('base64url') === value
  );
}

export interface StepUpProof {
  steppedUpAt: string;
  validForSeconds: number;
}

/** Require a fresh exact server proof, not any successful-looking JSON or an expired prior proof. */
export function readStepUpProof(raw: unknown, started: number, now: number): StepUpProof | null {
  const proof = row(raw);
  const at = proof?.steppedUpAt;
  const seconds = proof?.validForSeconds;
  if (
    typeof at !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/.test(at) ||
    typeof seconds !== 'number' ||
    !Number.isSafeInteger(seconds) ||
    seconds < 1 ||
    seconds > 86400 ||
    now < started
  )
    return null;
  const whole = at.slice(0, 19);
  const wholeMs = Date.parse(whole + 'Z');
  const timestamp = Date.parse(at);
  if (
    !Number.isFinite(wholeMs) ||
    new Date(wholeMs).toISOString().slice(0, 19) !== whole ||
    !Number.isFinite(timestamp) ||
    timestamp < started - 5000 ||
    timestamp > now + 5000 ||
    timestamp + seconds * 1000 <= now
  )
    return null;
  return { steppedUpAt: at, validForSeconds: seconds };
}

export function readStepUpOptions(raw: unknown): AssertionOptionsJSON | null {
  const options = row(raw);
  if (
    !options ||
    !b64(options.challenge, 32, 32) ||
    typeof options.rpId !== 'string' ||
    !/^[a-z0-9.-]{1,253}$/i.test(options.rpId) ||
    typeof options.timeoutMs !== 'number' ||
    !Number.isSafeInteger(options.timeoutMs) ||
    options.timeoutMs < 1 ||
    options.timeoutMs > 600000 ||
    (options.userVerification !== 'required' && options.userVerification !== 'preferred') ||
    !Array.isArray(options.allowCredentials) ||
    options.allowCredentials.length === 0 ||
    options.allowCredentials.length > 10
  )
    return null;
  const allowed: AssertionOptionsJSON['allowCredentials'] = [];
  for (const rawCredential of options.allowCredentials) {
    const credential = row(rawCredential);
    if (
      !credential ||
      !b64(credential.id, 1024) ||
      !Array.isArray(credential.transports) ||
      credential.transports.length > 10 ||
      !credential.transports.every(
        (transport): transport is string =>
          typeof transport === 'string' && /^[a-z-]{1,32}$/.test(transport),
      )
    )
      return null;
    allowed.push({ id: credential.id, transports: credential.transports });
  }
  return {
    challenge: options.challenge,
    rpId: options.rpId,
    timeoutMs: options.timeoutMs,
    allowCredentials: allowed,
    userVerification: options.userVerification,
  };
}

/** Correlates this browser response with the exact challenge; the API verifies the signature and origin. */
export function matchesStepUpChallenge(response: unknown, challenge: string): boolean {
  if (typeof response !== 'string' || response.length > 20000 || !b64(challenge, 32, 32))
    return false;
  try {
    const outer = row(JSON.parse(response)),
      data = row(outer?.response);
    if (
      outer?.type !== 'public-key' ||
      !b64(outer.rawId, 1024) ||
      outer.id !== outer.rawId ||
      !b64(data?.clientDataJSON, 8192) ||
      !b64(data?.authenticatorData, 8192) ||
      !b64(data?.signature, 8192)
    )
      return false;
    const client = row(JSON.parse(Buffer.from(data.clientDataJSON, 'base64url').toString('utf8')));
    return client?.type === 'webauthn.get' && client.challenge === challenge;
  } catch {
    return false;
  }
}
