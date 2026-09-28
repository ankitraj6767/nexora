/**
 * Input checks shared by the console's Server Actions.
 *
 * A Server Action is a public endpoint, so every id it receives is re-checked here before it is encoded
 * into a path. These are courtesy checks: the server validates everything again.
 */

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: string | undefined | null): value is string {
  return typeof value === 'string' && UUID_PATTERN.test(value);
}

/** An ISO instant from a `datetime-local` value converted on the client, or null if it is not one. */
export function isoInstant(value: string | undefined | null): string | null {
  if (typeof value !== 'string' || value === '') {
    return null;
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** A calendar date as `YYYY-MM-DD` (what `<input type="date">` yields), or null if it is not a real one. */
export function isoDate(value: string | undefined | null): string | null {
  if (typeof value !== 'string' || !ISO_DATE_PATTERN.test(value)) {
    return null;
  }
  const date = new Date(`${value}T00:00:00Z`);
  // `2025-02-30` parses, as 2 March; round-tripping catches it.
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value ? value : null;
}

/**
 * A grant expiry from a `YYYY-MM-DD` date input, as the end of that day in UTC — so "until the 30th" does
 * not lapse at midnight on the 29th for a reviewer east of Greenwich. Empty means no expiry.
 *
 * @param maxDays the server's cap (`GRANT_MAX_DAYS`); re-checked there
 */
export function grantExpiryOf(
  expiresOn: string,
  maxDays: number,
): { expiresAt: string | undefined } | { error: string } {
  if (expiresOn === '') {
    return { expiresAt: undefined };
  }
  if (isoDate(expiresOn) === null) {
    return { error: 'Choose an expiry date, or leave it empty for no expiry.' };
  }
  const end = new Date(`${expiresOn}T23:59:59Z`);
  const now = Date.now();
  if (end.getTime() <= now) {
    return { error: 'The expiry has to be in the future.' };
  }
  if (end.getTime() - now > maxDays * 86_400_000) {
    return { error: `A grant can last at most ${maxDays} days.` };
  }
  return { expiresAt: end.toISOString() };
}

/**
 * A courtesy check mirroring `StaffAccountService.normaliseEmail`: one `@`, something before it, a dot
 * after it, no whitespace. The server normalises and re-checks.
 */
export function looksLikeEmail(value: string, max: number): boolean {
  const at = value.indexOf('@');
  return (
    value.length > 0 &&
    value.length <= max &&
    at > 0 &&
    at === value.lastIndexOf('@') &&
    at < value.length - 1 &&
    value.indexOf('.', at) > 0 &&
    !/\s/.test(value)
  );
}

/**
 * A same-origin path to return to after sign-in, or null.
 *
 * Only an absolute path on this console: `//evil.example` and `/\evil.example` are protocol-relative to a
 * browser and would turn the sign-in form into an open redirect.
 */
export function safeReturnPath(value: string | undefined | null): string | null {
  if (typeof value !== 'string' || value.length > 2048) {
    return null;
  }
  if (!value.startsWith('/') || value.startsWith('//') || value.startsWith('/\\')) {
    return null;
  }
  // Control characters (a smuggled newline or tab) have no place in a path this console produces.
  // eslint-disable-next-line no-control-regex
  return /[\u0000-\u001f\u007f]/.test(value) ? null : value;
}
