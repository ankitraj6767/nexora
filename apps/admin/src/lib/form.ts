/**
 * Reading fields out of a `FormData` safely.
 *
 * ## Why this exists rather than `String(formData.get(name) ?? '')`
 *
 * `FormData.get` is typed `FormDataEntryValue | null`, which is `string | File | null`. So
 * `String(formData.get('reason') ?? '')` is well typed and wrong: if the request carries a file part
 * under that name, `String(File)` produces the literal text `"[object Object]"`.
 *
 * That is not a theoretical concern for this console. The values read this way are a case id, a lock
 * token, an enforcement action, a policy rule citation and a moderator's rationale — all of which are
 * sent to the API and two of which end up in an audit row. A rationale recorded as `"[object Object]"`
 * is an unfalsifiable audit entry, and a `caseId` of `"[object Object]"` is a 404 that looks like a bug
 * in the server. Neither fails any type check, and a multipart body is trivially attacker-supplied
 * because a Server Action's endpoint accepts whatever is posted to it.
 *
 * The linter found every one of these the first time it ran (`@typescript-eslint/no-base-to-string`,
 * 11 occurrences across two files).
 *
 * ## The rule
 *
 * A non-string entry is treated as absent, not coerced. The caller's existing "missing field" branch
 * then handles it, which is already written and already correct — whereas a coerced value flows onward
 * and is only noticed later, somewhere else.
 */

/** The value of a text field, trimmed, or `''` when absent or not a string. */
export function formString(formData: FormData, name: string): string {
  const value = formData.get(name);
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * As {@link formString} but without trimming.
 *
 * For fields where surrounding whitespace is the user's own content. Rare; a rationale is trimmed, a
 * password would not be.
 */
export function formStringRaw(formData: FormData, name: string): string {
  const value = formData.get(name);
  return typeof value === 'string' ? value : '';
}

/**
 * A checkbox or boolean-ish field.
 *
 * Absent means false, because an unchecked checkbox is not submitted at all — which is why this cannot
 * be expressed as a comparison against `'false'`.
 */
export function formBoolean(formData: FormData, name: string): boolean {
  const value = formString(formData, name).toLowerCase();
  return value === 'on' || value === 'true' || value === '1';
}

/**
 * A non-negative integer field, or `null` when absent or unparseable.
 *
 * `null` rather than `0`: for a suspension duration those mean "not specified" and "expire
 * immediately", and conflating them would silently turn a malformed field into a no-op enforcement.
 */
export function formInteger(formData: FormData, name: string): number | null {
  const raw = formString(formData, name);
  if (raw === '') {
    return null;
  }
  // Deliberately not parseInt, which reads "12abc" as 12 and "1e5" as 1.
  if (!/^\d+$/.test(raw)) {
    return null;
  }
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) ? parsed : null;
}
