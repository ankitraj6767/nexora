function javaBlank(value: string): boolean {
  return Array.from(value).every((char) => {
    const c = char.charCodeAt(0);
    return (
      (c >= 9 && c <= 13) ||
      (c >= 28 && c <= 32) ||
      c === 0x1680 ||
      (c >= 0x2000 && c <= 0x2006) ||
      (c >= 0x2008 && c <= 0x200a) ||
      c === 0x2028 ||
      c === 0x2029 ||
      c === 0x205f ||
      c === 0x3000
    );
  });
}
/** Native collection labels preserve case and Java trim, and the URL's explicit empty value is
 * the unlabelled collection. Do not reinterpret arbitrary whitespace or a repeated query. */
export function savedCollectionName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 60 &&
    value.charCodeAt(0) > 32 &&
    value.charCodeAt(value.length - 1) > 32 &&
    !javaBlank(value)
  );
}
export function canonicalCollectionDraft(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 60) return null;
  let first = 0,
    after = value.length;
  while (first < after && value.charCodeAt(first) <= 32) first++;
  while (after > first && value.charCodeAt(after - 1) <= 32) after--;
  const canonical = value.slice(first, after);
  return savedCollectionName(canonical) ? canonical : null;
}
