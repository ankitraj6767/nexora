import { expect, it } from 'vitest';
import { publicEventCalendar } from './event-calendar';

const stamp = new Date('2026-12-15T12:10:09.000Z');
const publicId = '12345678-1234-4123-8123-ABCDEF123456';
const event = {
  id: publicId,
  state: 'SCHEDULED',
  visibility: 'PUBLIC',
  title: 'Museum visit',
  startsAt: '2026-12-18T13:20:30.123456Z',
  endsAt: '2026-12-18T14:20:30Z',
} as const;

const make = (input: Parameters<typeof publicEventCalendar>[0] = event, now = stamp) =>
  publicEventCalendar(input, 'Fixture Brand', now);
const lines = (file: string | null) => (file ?? '').split('\r\n');

it('writes a standalone UTC event with stable public UID, never an invitation or subscription', () => {
  expect(lines(make())).toEqual([
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Fixture Brand//Public Event Calendar//EN',
    'CALSCALE:GREGORIAN',
    'BEGIN:VEVENT',
    'UID:12345678-1234-4123-8123-abcdef123456',
    'DTSTAMP:20261215T121009Z',
    'DTSTART:20261218T132030Z',
    'DTEND:20261218T142030Z',
    'SUMMARY:Museum visit',
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ]);
  expect(lines(make(event, new Date('2026-12-16T00:00:00Z')))[5]).toBe(lines(make())[5]);
});

it('omits DTEND when the event has no end rather than inventing a duration', () => {
  const result = make({ ...event, endsAt: undefined });
  expect(result).toContain('DTSTART:20261218T132030Z');
  expect(result).not.toContain('DTEND');
  expect(result).not.toContain('DURATION');
});

it('escapes ordinary commas, semicolons, backslashes and line endings in the public title', () => {
  const file = make({ ...event, title: 'Walk, talk; G\\H\r\nsecond line\rthird\nfourth' });
  expect(lines(file).find((line) => line.startsWith('SUMMARY:'))).toBe(
    'SUMMARY:Walk\\, talk\\; G\\\\H\\nsecond line\\nthird\\nfourth',
  );
});

it('folds UTF-8 lines to 75 octets without splitting an emoji or a Hindi code point', () => {
  const title = 'कला 🎨 '.repeat(24).trim();
  const file = make({ ...event, title }) ?? '';
  expect(file).toContain('\r\n ');
  for (const line of lines(file))
    expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
  expect(file.replaceAll('\r\n ', '')).toContain(`SUMMARY:${title}\r\n`);
});

it('never includes visible or restricted event metadata that is not part of the snapshot', () => {
  const full = {
    ...event,
    hostId: 'inert-host',
    onlineUrl: 'https://meeting.invalid',
    locationName: 'Hidden fixture location',
    cohostIds: ['inert-cohost'],
    goingCount: 47,
    viewerRsvp: 'GOING',
    description: 'Inert private note',
  };
  const file = make(full);
  expect(file).not.toContain('meeting.invalid');
  expect(file).not.toContain('Hidden fixture');
  expect(file).not.toContain('inert-host');
  expect(file).not.toContain('inert-cohost');
  expect(file).not.toContain('Inert private note');
  expect(file).not.toMatch(/(?:ATTENDEE|ORGANIZER|LOCATION|URL|METHOD|VALARM|DESCRIPTION):/);
});

it.each(['FOLLOWERS', 'FRIENDS', 'CLOSE_FRIENDS', 'COMMUNITY', 'PRIVATE'] as const)(
  'never exports visibility %s, even when the page has otherwise legitimately shown the event',
  (visibility) => {
    expect(make({ ...event, visibility })).toBeNull();
  },
);

it.each(['CANCELLED', 'COMPLETED'] as const)('never exports an event in %s state', (state) => {
  expect(make({ ...event, state })).toBeNull();
});

it.each([
  { startsAt: '2026-12-15T12:10:09Z', endsAt: undefined },
  { startsAt: '2026-12-14T12:00:00Z', endsAt: undefined },
  { startsAt: '2027-02-29T12:00:00Z', endsAt: undefined },
  { startsAt: '2026-12-20T12:00:00', endsAt: undefined },
  { startsAt: '2026-12-20T12:00:00+05:30', endsAt: undefined },
  { endsAt: '2026-12-18T13:20:30Z' },
  { endsAt: '2026-12-18T13:20:30.900Z' },
  { title: '   ' },
  { id: 'invalid-id' },
])('does not create a file for a past, malformed or unrepresentable event snapshot', (override) => {
  expect(make({ ...event, ...override })).toBeNull();
});
