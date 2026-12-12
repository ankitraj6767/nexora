import type { EventView } from './types';

type CalendarEvent = Pick<
  EventView,
  'id' | 'title' | 'state' | 'visibility' | 'startsAt' | 'endsAt'
>;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const instant = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;
const encoder = new TextEncoder();

function utcInstant(value: string): Date | null {
  if (!instant.test(value)) return null;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 19) !== value.slice(0, 19)) {
    return null;
  }
  return date;
}

function compactUtc(date: Date): string {
  return date.toISOString().slice(0, 19).replace(/[:-]/g, '') + 'Z';
}

/** RFC 5545 §§3.1 and 3.3.11: TEXT escapes, CRLF, and UTF-8 content line folding. */
function calendarText(value: string): string {
  let result = '';
  for (const char of value.replace(/\r\n?/g, '\n')) {
    const code = char.codePointAt(0) ?? 0;
    if (char === '\n') result += '\\n';
    else if (char === '\\' || char === ',' || char === ';') result += '\\' + char;
    else if (code >= 0x20 && code !== 0x7f && (code < 0xd800 || code > 0xdfff)) result += char;
  }
  return result;
}

function fold(line: string): string {
  let result = '';
  let bytes = 0;
  for (const char of line) {
    const width = encoder.encode(char).length;
    if (bytes + width > 75) {
      result += '\r\n ';
      bytes = 1;
    }
    result += char;
    bytes += width;
  }
  return result;
}

/** A point-in-time local calendar file, never a calendar subscription or an invitation. */
export function publicEventCalendar(
  event: CalendarEvent,
  productName: string,
  now: Date,
): string | null {
  if (event.visibility !== 'PUBLIC' || event.state !== 'SCHEDULED' || !uuid.test(event.id)) {
    return null;
  }
  if (!Number.isFinite(now.getTime())) return null;
  const nowIso = now.toISOString();
  if (!instant.test(nowIso)) return null;
  const start = utcInstant(event.startsAt);
  if (!start || start <= now) return null;
  const startValue = compactUtc(start);
  let endValue: string | undefined;
  if (event.endsAt !== undefined) {
    const end = utcInstant(event.endsAt);
    if (!end || end <= start) return null;
    endValue = compactUtc(end);
    if (endValue === startValue) return null;
  }
  const title = calendarText(event.title.trim());
  const product = calendarText(productName.trim());
  if (!title || !product) return null;

  return (
    [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      `PRODID:-//${product}//Public Event Calendar//EN`,
      'CALSCALE:GREGORIAN',
      'BEGIN:VEVENT',
      `UID:${event.id.toLowerCase()}`,
      `DTSTAMP:${compactUtc(now)}`,
      `DTSTART:${startValue}`,
      ...(endValue ? [`DTEND:${endValue}`] : []),
      `SUMMARY:${title}`,
      'END:VEVENT',
      'END:VCALENDAR',
    ]
      .map(fold)
      .join('\r\n') + '\r\n'
  );
}
