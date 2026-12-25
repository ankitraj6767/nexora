export interface TotpEnrolment {
  secret: string;
  provisioningUri: string;
  issuer: string;
}

/** Match the backend's 160-bit seed and exact URI label, parameters and owner. */
export function readTotpEnrolment(value: unknown, handle: string): TotpEnrolment | null {
  if (!value || typeof value !== 'object') return null;
  const { secret, provisioningUri, issuer } = value as Record<string, unknown>;
  if (
    typeof secret !== 'string' ||
    secret.length !== 32 ||
    !/^[A-Z2-7]{32}$/.test(secret) ||
    typeof issuer !== 'string' ||
    issuer.length < 1 ||
    issuer.length > 120 ||
    [...issuer].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127) ||
    typeof provisioningUri !== 'string' ||
    provisioningUri.length > 2048
  )
    return null;
  try {
    const uri = new URL(provisioningUri);
    if (
      uri.protocol !== 'otpauth:' ||
      uri.host !== 'totp' ||
      uri.username ||
      uri.password ||
      uri.hash ||
      !uri.pathname.startsWith('/') ||
      uri.pathname.slice(1).split('/').length !== 1 ||
      decodeURIComponent(uri.pathname.slice(1)) !== issuer + ':@' + handle
    )
      return null;
    const params = uri.searchParams;
    const expected = { secret, issuer, algorithm: 'SHA1', digits: '6', period: '30' };
    if (
      [...params].length !== 5 ||
      Object.entries(expected).some(
        ([key, wanted]) => params.getAll(key).length !== 1 || params.get(key) !== wanted,
      )
    )
      return null;
    return { secret, provisioningUri, issuer };
  } catch {
    return null;
  }
}
