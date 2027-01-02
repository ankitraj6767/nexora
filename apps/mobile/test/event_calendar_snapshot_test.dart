import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:nexora_mobile/src/core/system_share.dart';
import 'package:nexora_mobile/src/features/events/event_detail_screen.dart';
import 'package:nexora_mobile/src/features/home/home_shell.dart';
import 'package:nexora_mobile/src/l10n/generated/app_localizations.dart';
import 'package:nexora_mobile/src/theme/brand.dart';
import 'package:nexora_mobile/src/util/event_calendar.dart';

import 'event_detail_owner_receipt_test.dart' as detail;
import 'support/harness.dart';

const id = detail.id;
const path = detail.path;
final future = DateTime.now().toUtc().add(const Duration(days: 2));
final start = DateTime.utc(future.year, future.month, future.day, 10);
final end = start.add(const Duration(hours: 1));

Map<String, Object?> event() => {
  ...detail.event(),
  'startsAt': start.toIso8601String(),
  'endsAt': end.toIso8601String(),
  'description': 'Synthetic private detail excluded from calendar',
  'locationName': 'Synthetic location excluded from calendar',
};
String compact(DateTime d) {
  final value = d
      .toUtc()
      .toIso8601String()
      .substring(0, 19)
      .replaceAll('-', '')
      .replaceAll(':', '');
  return '${value}Z';
}

Object error(int status, String code) => FakeBackend.json({
  'error': {'code': code, 'message': 'Synthetic event read error'},
}, status);
const button = Key('event-calendar-share');

class Fixture {
  Fixture({Map<String, Object?>? current}) {
    addTearDown(h.services.dispose);
    h.backend
      ..on('GET', path, (_) => current ?? event())
      ..on(
        'GET',
        '$path/discussion',
        (_) => {'items': <Object>[], 'nextCursor': null, 'totalCount': null},
      );
    final previous = SystemShare.shareCalendarFile;
    SystemShare.shareCalendarFile = (bytes, {origin}) async {
      captured.add(utf8.decode(bytes));
      origins.add(origin);
      return outcome;
    };
    addTearDown(() => SystemShare.shareCalendarFile = previous);
  }
  final h = TestHarness();
  final captured = <String>[];
  final origins = <Rect?>[];
  SystemShareOutcome outcome = SystemShareOutcome.shared;

  Future<void> open(WidgetTester t) async {
    await bootApp(t, h);
    await t.pumpAndSettle();
    GoRouter.of(t.element(find.byType(HomeShell))).push('/e/$id');
    await t.pumpAndSettle();
    expect(find.byType(EventDetailScreen), findsOneWidget);
    expect(h.backend.calls('GET', path), hasLength(1));
    expect(captured, isEmpty);
  }

  Future<void> tapShare(WidgetTester t, {bool settle = true}) async {
    final target = find.byKey(button);
    if (target.evaluate().isEmpty) {
      await t.scrollUntilVisible(
        target,
        200,
        scrollable: find
            .descendant(
              of: find.byType(EventDetailScreen),
              matching: find.byType(Scrollable),
            )
            .first,
      );
    }
    await t.ensureVisible(target);
    await t.pumpAndSettle();
    expect(target.hitTestable(), findsOneWidget);
    expect(t.widget<OutlinedButton>(target).onPressed, isNotNull);
    await t.tap(target);
    await t.pump();
    if (settle) {
      await t.pumpAndSettle();
    }
  }
}

PublicEventCalendarSnapshot? calendar({
  Object? eventId = id,
  Object? title = 'Public fixture',
  Object? visibility = 'PUBLIC',
  Object? state = 'SCHEDULED',
  Object? starts = '2030-01-02T10:00:00.123456Z',
  Object? ends = '2030-01-02T11:00:00Z',
  DateTime? now,
  String product = Brand.name,
}) => PublicEventCalendarSnapshot.checked(
  id: eventId,
  title: title,
  visibility: visibility,
  state: state,
  startsAt: starts,
  endsAt: ends,
  now: now ?? DateTime.utc(2030, 1, 1),
  productName: product,
);

void main() {
  test(
    'RFC5545 exact UTC point-in-time bytes, optional end and no extra properties',
    () {
      final snapshot = calendar()!;
      final text = utf8.decode(snapshot.bytes);
      expect(
        text,
        [
          'BEGIN:VCALENDAR',
          'VERSION:2.0',
          'PRODID:-//${Brand.name}//Public Event Calendar//EN',
          'CALSCALE:GREGORIAN',
          'BEGIN:VEVENT',
          'UID:$id',
          'DTSTAMP:20300101T000000Z',
          'DTSTART:20300102T100000Z',
          'DTEND:20300102T110000Z',
          'SUMMARY:Public fixture',
          'END:VEVENT',
          'END:VCALENDAR',
          '',
        ].join('\r\n'),
      );
      final noEnd = utf8.decode(calendar(ends: null)!.bytes);
      expect(noEnd, isNot(contains('DTEND:')));
      expect(noEnd, contains('DTSTART:20300102T100000Z\r\n'));
    },
  );

  test(
    'calendar title escaping, control removal and UTF8 octet folding cannot create fields',
    () {
      final long = List.filled(35, 'ह😀').join();
      final title = 'A, B; C\\D\r\nATTENDEE:fake\u0001\u007f $long';
      final text = utf8.decode(calendar(title: title)!.bytes);
      final lines = text.split('\r\n');
      expect(lines.every((line) => utf8.encode(line).length <= 75), isTrue);
      expect(lines.any((line) => line.startsWith(' ')), isTrue);
      final unfolded = text.replaceAll('\r\n ', '');
      expect(
        unfolded,
        contains('SUMMARY:A\\, B\\; C\\\\D\\nATTENDEE:fake $long\r\n'),
      );
      expect(unfolded, isNot(contains('\r\nATTENDEE:')));
      expect(unfolded, isNot(contains('\u0001')));
      expect(unfolded, isNot(contains('\u007f')));
      expect(text.replaceAll('\r\n', ''), isNot(contains('\n')));
    },
  );

  test(
    'only exact public scheduled future UUID title and usable UTC start/end can be exported',
    () {
      final invalid = [
        calendar(visibility: 'PRIVATE'),
        calendar(visibility: 'COMMUNITY'),
        calendar(visibility: 'FOLLOWERS'),
        calendar(state: 'CANCELLED'),
        calendar(state: 'COMPLETED'),
        calendar(eventId: 'wrong'),
        calendar(title: '   '),
        calendar(title: '\u0001'),
        calendar(product: ' '),
        calendar(starts: '2030-02-30T12:00:00Z'),
        calendar(starts: '2030-01-02T10:00:00+00:00'),
        calendar(starts: '2030-01-01T00:00:00Z'),
        calendar(starts: '2029-12-31T00:00:00Z'),
        calendar(ends: '2030-01-02T09:59:59Z'),
        calendar(ends: '2030-01-02T10:00:00.123456Z'),
        calendar(ends: '2030-01-02T10:00:00.223456Z'),
        calendar(ends: '2030-02-30T12:00:00Z'),
      ];
      expect(invalid, everyElement(isNull));
    },
  );

  testWidgets(
    'registered public future event has explicit calendar snapshot action without prefetch',
    (t) async {
      final f = Fixture();
      await f.open(t);
      final l = await english();
      expect(find.byKey(button), findsOneWidget);
      expect(find.text(l.eventCalendarSnapshot), findsOneWidget);
      await f.tapShare(t);
      expect(f.h.backend.calls('GET', path), hasLength(2));
      expect(f.captured, hasLength(1));
      expect(f.origins.single, isNotNull);
      final text = f.captured.single;
      expect(text, contains('UID:$id\r\n'));
      expect(text, contains('DTSTART:${compact(start)}\r\n'));
      expect(text, contains('DTEND:${compact(end)}\r\n'));
      expect(text, contains('SUMMARY:Synthetic event\r\n'));
      for (final forbidden in [
        detail.join,
        'Synthetic private detail',
        'Synthetic location',
        'synthetic-host',
        'LOCATION:',
        'DESCRIPTION:',
        'ATTENDEE:',
        'ORGANIZER:',
        'URL:',
      ]) {
        expect(text, isNot(contains(forbidden)));
      }
      expect(
        f.h.backend.requests.where(
          (r) => r.method != 'GET' && r.url.path.startsWith(path),
        ),
        isEmpty,
      );
      expect(find.text(l.eventCalendarShareUnavailable), findsNothing);
    },
  );

  for (final (label, patch) in <(String, Map<String, Object?>)>[
    ('private', {'visibility': 'PRIVATE'}),
    ('restricted audience', {'visibility': 'FOLLOWERS'}),
    ('cancelled', {'state': 'CANCELLED'}),
    ('completed', {'state': 'COMPLETED'}),
    ('past', {'startsAt': '2020-01-01T10:00:00Z', 'endsAt': null}),
  ]) {
    testWidgets(
      '$label current event has no calendar control or additional read',
      (t) async {
        final f = Fixture(current: {...event(), ...patch});
        await f.open(t);
        expect(find.byKey(button), findsNothing);
        expect(f.captured, isEmpty);
        expect(f.h.backend.calls('GET', path), hasLength(1));
      },
    );
  }

  for (final (label, patch) in <(String, Map<String, Object?>)>[
    ('became private', {'visibility': 'PRIVATE'}),
    ('was cancelled', {'state': 'CANCELLED'}),
    ('title changed', {'title': 'Changed synthetic title'}),
    (
      'time changed',
      {
        'startsAt': start.add(const Duration(hours: 2)).toIso8601String(),
        'endsAt': end.add(const Duration(hours: 2)).toIso8601String(),
      },
    ),
    (
      'malformed wire UTC',
      {'startsAt': start.toIso8601String().replaceFirst('Z', '+00:00')},
    ),
    (
      'expired before fresh read',
      {'startsAt': '2020-01-01T10:00:00Z', 'endsAt': null},
    ),
  ]) {
    testWidgets(
      'fresh current event $label, no handoff until explicit review',
      (t) async {
        final f = Fixture();
        var reads = 0;
        f.h.backend.on(
          'GET',
          path,
          (_) => ++reads == 1 ? event() : {...event(), ...patch},
        );
        await f.open(t);
        final l = await english();
        await f.tapShare(t);
        expect(f.h.backend.calls('GET', path), hasLength(2));
        expect(f.captured, isEmpty);
        expect(find.byKey(button), findsNothing);
        expect(find.text(l.eventCalendarChanged), findsWidgets);
      },
    );
  }

  testWidgets(
    'transient fresh read explicit retry, unavailable and dismissed handoffs never imply import',
    (t) async {
      final f = Fixture();
      var reads = 0;
      f.h.backend.on(
        'GET',
        path,
        (_) => ++reads == 2 ? error(503, 'DEPENDENCY_UNAVAILABLE') : event(),
      );
      await f.open(t);
      final l = await english();
      await f.tapShare(t);
      expect(f.captured, isEmpty);
      expect(find.text(l.eventCalendarShareUnavailable), findsOneWidget);
      expect(f.h.backend.calls('GET', path), hasLength(2));
      f.outcome = SystemShareOutcome.unavailable;
      await f.tapShare(t);
      expect(f.captured, hasLength(1));
      expect(f.h.backend.calls('GET', path), hasLength(3));
      f.outcome = SystemShareOutcome.dismissed;
      await f.tapShare(t);
      expect(f.captured, hasLength(2));
      expect(f.h.backend.calls('GET', path), hasLength(4));
    },
  );

  testWidgets(
    'definitive fresh denial retires old current event and never hands off',
    (t) async {
      final f = Fixture();
      var reads = 0;
      f.h.backend.on(
        'GET',
        path,
        (_) => ++reads == 1 ? event() : error(404, 'NOT_FOUND'),
      );
      await f.open(t);
      final l = await english();
      await f.tapShare(t);
      expect(f.captured, isEmpty);
      expect(find.byKey(button), findsNothing);
      expect(find.text('Synthetic event'), findsNothing);
      expect(find.text(l.eventDetailReviewTitle), findsOneWidget);
      expect(f.h.backend.calls('GET', path), hasLength(2));
    },
  );

  testWidgets(
    'held fresh response retires on account replacement; duplicate tap cannot dispatch',
    (t) async {
      final f = Fixture();
      final held = Completer<Object?>();
      var reads = 0;
      f.h.backend.on('GET', path, (_) => ++reads == 1 ? event() : held.future);
      await f.open(t);
      await f.tapShare(t, settle: false);
      expect(f.h.backend.calls('GET', path), hasLength(2));
      final tile = find.byKey(button);
      expect(t.widget<OutlinedButton>(tile).onPressed, isNull);
      await detail.replace(
        f.h,
        current: {...event(), 'title': 'Replacement synthetic event'},
      );
      await t.pumpAndSettle();
      held.complete(event());
      await t.pumpAndSettle();
      expect(f.captured, isEmpty);
      expect(find.text('Synthetic event'), findsNothing);
      expect(find.text('Replacement synthetic event'), findsWidgets);
    },
  );

  testWidgets(
    'offstage event while fresh calendar read held cannot launch a handoff',
    (t) async {
      final f = Fixture();
      final held = Completer<Object?>();
      var reads = 0;
      f.h.backend.on('GET', path, (_) => ++reads == 1 ? event() : held.future);
      await f.open(t);
      await f.tapShare(t, settle: false);
      expect(f.h.backend.calls('GET', path), hasLength(2));
      GoRouter.of(t.element(find.byType(EventDetailScreen))).push('/settings');
      await t.pumpAndSettle();
      held.complete(event());
      await t.pumpAndSettle();
      expect(f.captured, isEmpty);
    },
  );

  testWidgets(
    'Arabic 320x480 public calendar copy and explicit action remain reachable',
    (t) async {
      t.view.physicalSize = const Size(320, 480);
      t.view.devicePixelRatio = 1;
      addTearDown(t.view.resetPhysicalSize);
      addTearDown(t.view.resetDevicePixelRatio);
      final f = Fixture();
      await f.h.services.store.writeLocale('ar');
      await f.open(t);
      final context = t.element(find.byType(EventDetailScreen));
      expect(Directionality.of(context), TextDirection.rtl);
      expect(find.text(L10n.of(context).eventCalendarShare), findsOneWidget);
      await f.tapShare(t);
      expect(f.captured, hasLength(1));
      expect(t.takeException(), isNull);
    },
  );
}
