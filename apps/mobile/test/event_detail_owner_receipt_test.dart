import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/events/event_detail_screen.dart';
import 'package:nexora_mobile/src/models/event.dart';

import 'support/harness.dart';

const id = '00000000-0000-4000-8000-000000000801';
const path = '/api/v1/events/$id';
const join = 'https://meeting.example.invalid/synthetic-only';
const roster = '$path/attendees';

Map<String, Object?> event({
  String target = id,
  String title = 'Synthetic event',
  String? rsvp = 'GOING',
  bool manager = false,
  String? link = join,
  String state = 'SCHEDULED',
  String? reason,
}) => {
  'id': target,
  'hostId': 'synthetic-host',
  'title': title,
  'visibility': 'PUBLIC',
  'startsAt': '2026-01-01T10:00:00Z',
  'online': true,
  'onlineUrl': link,
  'goingCount': 1,
  'interestedCount': 0,
  'state': state,
  'cohostIds': <String>[],
  'viewerRsvp': rsvp,
  'viewerInvited': false,
  'canManage': manager,
  'cancelReason': reason,
};

Map<String, Object?> attendee(String who) => {
  'userId': who,
  'displayName': 'Private attendee fixture',
  'status': 'GOING',
  'invited': true,
  'respondedAt': '2026-12-12T09:00:00Z',
};

Future<TestHarness> fixture({Map<String, Object?>? current}) async {
  final h = TestHarness();
  h.backend
    ..on('GET', path, (_) => current ?? event())
    ..on(
      'GET',
      roster,
      (_) => {
        'items': [attendee('private-fixture')],
        'nextCursor': null,
        'totalCount': null,
      },
    )
    ..on(
      'GET',
      '$path/discussion',
      (_) => {'items': <Object>[], 'nextCursor': null, 'totalCount': null},
    );
  await h.boot();
  return h;
}

Future<void> replace(TestHarness h, {Map<String, Object?>? current}) async {
  h.backend
    ..on(
      'GET',
      '/api/v1/users/me',
      (_) => {...viewerProfile, 'userId': 'new-synthetic-owner'},
    )
    ..on(
      'GET',
      path,
      (_) =>
          current ??
          event(title: 'Replacement event', rsvp: 'INTERESTED', link: null),
    );
  await h.services.session.adoptSession(
    const TokenPair(
      accessToken: 'replacement-fixture-token',
      refreshToken: 'replacement-refresh',
    ),
  );
}

void main() {
  test(
    'exact event and RSVP/cancel view enforce identity and actual standing',
    () async {
      final h = await fixture();
      final service = h.services.events;
      expect((await service.byIdExact(id)).hasJoinLink, isTrue);
      expect(
        (await service.byIdExact(id)).hasEnded,
        isFalse,
      ); // no-end scheduled is not over at its start.
      for (final invalid in [
        event(target: 'other-target'),
        event(rsvp: 'INTERESTED'),
        {...event(), 'canManage': null},
        http.Response(
          '{"id":"$id"}',
          206,
          headers: {'content-type': 'application/json'},
        ),
      ]) {
        h.backend.on('GET', path, (_) => invalid);
        await expectLater(service.byIdExact(id), throwsA(anything));
      }
      expect(
        Event.fromJson(event(manager: true, state: 'COMPLETED')).hasJoinLink,
        isFalse,
      );
      expect(
        Event.fromJson(event(link: 'javascript:alert(1)')).hasJoinLink,
        isFalse,
      );
      h.backend.on('POST', '$path/rsvp', (_) => event());
      await expectLater(service.rsvp(id, 'NOT_GOING'), throwsA(anything));
      h.backend.on(
        'POST',
        '$path/rsvp',
        (_) => event(rsvp: 'NOT_GOING', link: null),
      );
      expect((await service.rsvp(id, 'NOT_GOING')).hasJoinLink, isFalse);
      h.backend.on(
        'POST',
        '$path/cancel',
        (_) =>
            event(manager: true, state: 'CANCELLED', reason: 'Original reason'),
      );
      final cancelled = await service.cancel(
        id,
        reason: 'Different attempted reason',
      );
      expect(cancelled.cancelReason, 'Original reason');
      expect(cancelled.hasJoinLink, isFalse);
    },
  );

  test(
    'roster exact requested filter, signed cursor and real status, no guessed continuation',
    () async {
      final h = await fixture();
      h.backend.on('GET', roster, (request) {
        expect(request.url.queryParameters['status'], 'GOING');
        expect(request.url.queryParameters['cursor'], 'raw+/cursor==');
        return {
          'items': [attendee('private-fixture')],
          'nextCursor': 'next+/==',
          'totalCount': null,
        };
      });
      final result = await h.services.events.rosterExact(
        id,
        status: 'GOING',
        cursor: 'raw+/cursor==',
      );
      expect(result.items.single.rsvp, 'GOING');
      expect(result.nextCursor, 'next+/==');
      h.backend.on(
        'GET',
        roster,
        (_) => {
          'items': [attendee('private-fixture')],
          'nextCursor': 'raw+/cursor==',
        },
      );
      await expectLater(
        h.services.events.rosterExact(
          id,
          status: 'GOING',
          cursor: 'raw+/cursor==',
        ),
        throwsA(anything),
      );
      h.backend.on(
        'GET',
        roster,
        (_) => {
          'items': [attendee('private-fixture')],
          'nextCursor': null,
        },
      );
      await expectLater(
        h.services.events.rosterExact(id, status: 'NOT_GOING'),
        throwsA(anything),
      );
    },
  );

  testWidgets(
    'RSVP withdrawal retires link immediately; mismatched receipt enters read-only review',
    (t) async {
      final h = await fixture();
      final l = await english();
      final held = Completer<Object?>();
      h.backend.on('POST', '$path/rsvp', (_) => held.future);
      await pumpScreen(t, h, const EventDetailScreen(eventId: id));
      await t.pumpAndSettle();
      expect(find.text(join), findsOneWidget);
      expect(h.backend.calls('GET', roster), isEmpty);
      final notGoing = find.widgetWithText(OutlinedButton, l.eventsNotGoing);
      await t.ensureVisible(notGoing);
      await t.tap(notGoing);
      await t.pump();
      expect(find.text(join), findsNothing);
      held.complete(event());
      await t.pumpAndSettle();
      expect(find.text(l.eventDetailReviewTitle), findsOneWidget);
      expect(find.text(join), findsNothing);
      h.backend.on('GET', path, (_) => event(rsvp: 'NOT_GOING', link: null));
      await t.tap(find.text(l.eventDetailReviewCurrent));
      await t.pumpAndSettle();
      expect(find.text(join), findsNothing);
      expect(h.backend.calls('POST', '$path/rsvp'), hasLength(1));
      expect(jsonDecode(h.backend.calls('POST', '$path/rsvp').single.body), {
        'status': 'NOT_GOING',
      });
    },
  );

  testWidgets('late old owner RSVP receipt cannot unveil old event link', (
    t,
  ) async {
    final h = await fixture(current: event(rsvp: 'INTERESTED', link: null));
    final l = await english();
    final held = Completer<Object?>();
    h.backend.on('POST', '$path/rsvp', (_) => held.future);
    await pumpScreen(t, h, const EventDetailScreen(eventId: id));
    await t.pumpAndSettle();
    final going = find.widgetWithText(OutlinedButton, l.eventsGoing);
    await t.ensureVisible(going);
    await t.tap(going);
    await t.pump();
    await replace(h);
    await t.pumpAndSettle();
    held.complete(event());
    await t.pumpAndSettle();
    expect(find.text('Replacement event'), findsWidgets);
    expect(find.text(join), findsNothing);
    expect(h.backend.calls('POST', '$path/rsvp'), hasLength(1));
  });

  testWidgets(
    'explicit copy requires same current owner fresh matching link; old owner copy never reaches platform',
    (t) async {
      final h = await fixture();
      final l = await english();
      final copied = <Object?>[];
      final messenger =
          TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
      messenger.setMockMethodCallHandler(SystemChannels.platform, (call) async {
        if (call.method == 'Clipboard.setData') copied.add(call.arguments);
        return null;
      });
      addTearDown(
        () => messenger.setMockMethodCallHandler(SystemChannels.platform, null),
      );
      await pumpScreen(t, h, const EventDetailScreen(eventId: id));
      await t.pumpAndSettle();
      await t.tap(find.byTooltip(l.actionCopyLink));
      await t.pumpAndSettle();
      expect(copied, [
        {'text': join},
      ]);
      final held = Completer<Object?>();
      h.backend.on('GET', path, (_) => held.future);
      await t.tap(find.byTooltip(l.actionCopyLink));
      await t.pump();
      await replace(h);
      await t.pumpAndSettle();
      held.complete(event());
      await t.pumpAndSettle();
      expect(copied, hasLength(1));
      expect(find.text(join), findsNothing);
    },
  );

  testWidgets(
    'old manager roster response never paints after replacement nonmanager',
    (t) async {
      final h = await fixture(current: event(manager: true));
      final held = Completer<Object?>();
      h.backend.on('GET', roster, (_) => held.future);
      await pumpScreen(t, h, const EventDetailScreen(eventId: id));
      await t.pumpAndSettle();
      expect(h.backend.calls('GET', roster), hasLength(1));
      await replace(h);
      await t.pumpAndSettle();
      held.complete({
        'items': [attendee('private-fixture')],
        'nextCursor': null,
      });
      await t.pumpAndSettle();
      expect(find.text('Private attendee fixture'), findsNothing);
      expect(find.text(join), findsNothing);
      expect(h.backend.calls('GET', roster), hasLength(1));
    },
  );

  testWidgets(
    'old cancellation reason modal retires without dispatch under replacement owner',
    (t) async {
      final h = await fixture(current: event(manager: true));
      final l = await english();
      await pumpScreen(t, h, const EventDetailScreen(eventId: id));
      await t.pumpAndSettle();
      await t.tap(find.byTooltip(l.eventDetailCancelEvent));
      await t.pumpAndSettle();
      await t.enterText(
        find.byKey(const Key('event-cancel-reason')),
        'Private reason fixture',
      );
      await replace(h);
      await t.pumpAndSettle();
      expect(find.text('Private reason fixture'), findsNothing);
      expect(find.byKey(const Key('event-cancel-reason')), findsNothing);
      await t.tap(find.text(l.eventDetailKeepEvent));
      await t.pumpAndSettle();
      expect(h.backend.calls('POST', '$path/cancel'), isEmpty);
    },
  );

  testWidgets(
    'exact cancellation uses actual original reason and hides terminal joining URL',
    (t) async {
      final h = await fixture(current: event(manager: true));
      final l = await english();
      h.backend.on('POST', '$path/cancel', (r) {
        expect(jsonDecode(r.body), {'reason': 'Attempted cancellation'});
        return event(
          manager: true,
          state: 'CANCELLED',
          reason: 'Actual prior cancellation',
        );
      });
      await pumpScreen(t, h, const EventDetailScreen(eventId: id));
      await t.pumpAndSettle();
      await t.tap(find.byTooltip(l.eventDetailCancelEvent));
      await t.pumpAndSettle();
      await t.enterText(
        find.byKey(const Key('event-cancel-reason')),
        'Attempted cancellation',
      );
      await t.pump();
      expect(
        t
            .widget<FilledButton>(
              find.widgetWithText(FilledButton, l.eventDetailCancelEvent),
            )
            .onPressed,
        isNotNull,
      );
      await t.tap(find.widgetWithText(FilledButton, l.eventDetailCancelEvent));
      await t.pumpAndSettle();
      expect(h.backend.calls('POST', '$path/cancel'), hasLength(1));
      expect(
        find.text(
          l.eventDetailCancelledWithReason('Actual prior cancellation'),
        ),
        findsOneWidget,
      );
      expect(find.text(join), findsNothing);
      expect(h.backend.calls('POST', '$path/cancel'), hasLength(1));
    },
  );
  testWidgets(
    'same-owner target reuse retires a delayed previous detail response',
    (t) async {
      const second = '00000000-0000-4000-8000-000000000802';
      final h = await fixture();
      final held = Completer<Object?>();
      h.backend
        ..on('GET', path, (_) => held.future)
        ..on(
          'GET',
          '/api/v1/events/$second',
          (_) => event(
            target: second,
            title: 'Second current event',
            rsvp: 'INTERESTED',
            link: null,
          ),
        )
        ..on(
          'GET',
          '/api/v1/events/$second/discussion',
          (_) => {'items': <Object>[], 'nextCursor': null},
        );
      final target = ValueNotifier(id);
      addTearDown(target.dispose);
      await pumpScreen(
        t,
        h,
        ValueListenableBuilder<String>(
          valueListenable: target,
          builder: (context, value, _) => EventDetailScreen(eventId: value),
        ),
      );
      await t.pump();
      target.value = second;
      await t.pumpAndSettle();
      held.complete(event());
      await t.pumpAndSettle();
      expect(find.text('Second current event'), findsWidgets);
      expect(find.text('Synthetic event'), findsNothing);
      expect(find.text(join), findsNothing);
    },
  );

  testWidgets(
    'fresh different joining link is shown for explicit next tap, never copied unseen',
    (t) async {
      const newer = 'https://meeting.example.invalid/new-synthetic';
      final h = await fixture();
      final l = await english();
      final copied = <Object?>[];
      final messenger =
          TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
      messenger.setMockMethodCallHandler(SystemChannels.platform, (call) async {
        if (call.method == 'Clipboard.setData') copied.add(call.arguments);
        return null;
      });
      addTearDown(
        () => messenger.setMockMethodCallHandler(SystemChannels.platform, null),
      );
      await pumpScreen(t, h, const EventDetailScreen(eventId: id));
      await t.pumpAndSettle();
      h.backend.on('GET', path, (_) => event(link: newer));
      await t.tap(find.byTooltip(l.actionCopyLink));
      await t.pumpAndSettle();
      expect(copied, isEmpty);
      expect(find.text(newer), findsOneWidget);
      expect(find.text(join), findsNothing);
      await t.tap(find.byTooltip(l.actionCopyLink));
      await t.pumpAndSettle();
      expect(copied, [
        {'text': newer},
      ]);
    },
  );
}
