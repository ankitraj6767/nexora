import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/util/format.dart';

import 'support/harness.dart';

/// The event calls the app makes, pinned to the request shapes the API's records declare. Three of them were
/// wrong before (the RSVP body key, the missing cancel reason, the roster's `rsvp` query and field), and each
/// failed only against a real server.
void main() {
  const eventId = '0199a000-0000-7000-8000-000000000001';

  Map<String, Object?> eventJson() => {
        'id': eventId,
        'hostId': 'h',
        'title': 'Picnic',
        'visibility': 'PUBLIC',
        'startsAt': '2026-10-01T12:00:00Z',
        'online': false,
        'goingCount': 1,
        'interestedCount': 0,
        'state': 'SCHEDULED',
        'cohostIds': const [],
        'viewerInvited': false,
        'canManage': true,
      };

  test('RSVP sends `status`, as RsvpRequest names it', () async {
    final harness = TestHarness();
    harness.backend.on('POST', '/api/v1/events/*/rsvp', (_) => {...eventJson(),'viewerRsvp':'GOING'});
    await harness.boot();

    await harness.services.events.rsvp(eventId, 'GOING');

    final call = harness.backend.calls('POST', '/api/v1/events/*/rsvp').single;
    expect(jsonDecode(call.body), {'status': 'GOING'});
  });

  test('cancelling sends the required reason', () async {
    final harness = TestHarness();
    harness.backend.on('POST', '/api/v1/events/*/cancel', (_) => {...eventJson(),'state':'CANCELLED','cancelReason':'Rained out'});
    await harness.boot();

    await harness.services.events.cancel(eventId, reason: 'Rained out');

    final call = harness.backend.calls('POST', '/api/v1/events/*/cancel').single;
    expect(jsonDecode(call.body), {'reason': 'Rained out'});
  });

  test('the roster filters with `status`, pages by cursor, and reads each answer from `status`', () async {
    final harness = TestHarness();
    harness.backend.on('GET', '/api/v1/events/*/attendees', (request) {
      final cursor = request.url.queryParameters['cursor'];
      return {
        'items': [
          {
            'userId': cursor == null ? 'u1' : 'u2',
            'handle': cursor == null ? 'asha' : 'ravi',
            'displayName': cursor == null ? 'Asha' : 'Ravi',
            'status': 'NOT_GOING',
            'invited': true,
            'respondedAt': '2026-09-28T10:00:00Z',
          },
        ],
        'nextCursor': cursor == null ? 'c1' : null,
      };
    });
    await harness.boot();

    final first = await harness.services.events.roster(eventId, status: 'NOT_GOING', limit: 1);
    expect(first.items.single.rsvp, 'NOT_GOING');
    expect(first.items.single.invited, isTrue);
    expect(first.hasMore, isTrue);

    final second =
        await harness.services.events.roster(eventId, status: 'NOT_GOING', cursor: first.nextCursor);
    expect(second.items.single.userId, 'u2');
    expect(second.hasMore, isFalse);

    final calls = harness.backend.calls('GET', '/api/v1/events/*/attendees');
    expect(calls.first.url.queryParameters, containsPair('status', 'NOT_GOING'));
    expect(calls.first.url.queryParameters.containsKey('rsvp'), isFalse);
    expect(calls.last.url.queryParameters, containsPair('cursor', 'c1'));
  });

  test('an event zone is a UTC offset the server can parse, never an abbreviation', () {
    final zone = eventZoneOffset(DateTime(2026, 10, 1, 19, 30));
    expect(zone, matches(RegExp(r'^[+-]\d{2}:\d{2}$')));
    final offset = DateTime(2026, 10, 1, 19, 30).timeZoneOffset;
    final sign = offset.isNegative ? -1 : 1;
    final parts = zone.substring(1).split(':').map(int.parse).toList();
    expect(sign * (parts[0] * 60 + parts[1]), offset.inMinutes);
  });
}
