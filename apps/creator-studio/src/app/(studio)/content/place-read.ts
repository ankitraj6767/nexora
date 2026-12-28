import { checkedPlaceDraft } from './place-draft';

/** Project only the textual name from an already-authorized PostView. Coordinates never enter the Studio view. */
export function readPlaceLabel(raw: unknown): string | undefined {
  if (raw == null) return undefined;
  const unavailable = 'Place details could not be confirmed.';
  if (typeof raw !== 'object' || Array.isArray(raw)) return unavailable;
  const place = raw as Record<string, unknown>;
  const hasCoords = place.lat != null || place.lon != null;
  if (
    hasCoords &&
    (typeof place.lat !== 'number' ||
      !Number.isFinite(place.lat) ||
      place.lat < -90 ||
      place.lat > 90 ||
      typeof place.lon !== 'number' ||
      !Number.isFinite(place.lon) ||
      place.lon < -180 ||
      place.lon > 180)
  )
    return unavailable;
  if (place.name != null) {
    const name = checkedPlaceDraft(place.name);
    if (!name?.trim() || [...name].length > 160) return unavailable;
    return 'Place: ' + name;
  }
  return hasCoords ? 'A location is attached; coordinates are not shown here.' : unavailable;
}
