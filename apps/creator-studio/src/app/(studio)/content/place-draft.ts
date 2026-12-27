/** A user-typed name only. No provider, geolocation, coordinates, or lookup. */
export function checkedPlaceDraft(value: unknown): string | null {
  if (
    typeof value !== 'string' ||
    value.length > 320 ||
    [...value].some((char) => {
      const code = char.charCodeAt(0);
      return code < 32 || (code >= 127 && code <= 159);
    })
  )
    return null;
  return value;
}
export function finalizedPlaceName(value: unknown): string | null {
  const draft = checkedPlaceDraft(value);
  if (draft === null) return null;
  const clean = draft.trim();
  return [...clean].length <= 160 ? clean : null;
}
export function placeFormValue(
  data: FormData,
): { status: 'absent' | 'invalid' } | { status: 'ready'; name: string } {
  const values = data.getAll('postLocationName');
  if (values.length === 0) return { status: 'absent' };
  if (values.length !== 1) return { status: 'invalid' };
  const name = finalizedPlaceName(values[0]);
  if (name === null) return { status: 'invalid' };
  return name === '' ? { status: 'absent' } : { status: 'ready', name };
}
export function matchingPlaceReceipt(raw: unknown, expected: string | undefined): boolean {
  if (expected === undefined) return raw == null;
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const location = raw as Record<string, unknown>;
  return location.name === expected && location.lat == null && location.lon == null;
}
