/**
 * Reading fields out of a `FormData` safely.
 *
 * Shared verbatim with `apps/admin/src/lib/form.ts`. `FormData.get` is typed `string | File | null`,
 * so `String(formData.get(name) ?? '')` is well typed and wrong: a file part under that name becomes
 * the literal `"[object Object]"`. A non-string entry is treated as absent, not coerced, so the
 * caller's existing "missing field" branch handles it rather than a garbage value flowing onward.
 */

/** The value of a text field, trimmed, or `''` when absent or not a string. */
export function formString(formData: FormData, name: string): string {
  const value = formData.get(name);
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * As {@link formString} but without trimming, for fields where surrounding whitespace is the user's
 * own content — a password, never a slug.
 */
export function formStringRaw(formData: FormData, name: string): string {
  const value = formData.get(name);
  return typeof value === 'string' ? value : '';
}

/**
 * A checkbox or boolean-ish field. Absent means false, because an unchecked checkbox is not submitted
 * at all — which is why this cannot be a comparison against `'false'`.
 */
export function formBoolean(formData: FormData, name: string): boolean {
  const value = formString(formData, name).toLowerCase();
  return value === 'on' || value === 'true' || value === '1';
}
