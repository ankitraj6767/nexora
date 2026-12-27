import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:go_router/go_router.dart';
import 'package:nexora_mobile/src/l10n/generated/app_localizations.dart';
import 'package:nexora_mobile/src/services/services.dart';
import 'package:nexora_mobile/src/theme/theme.dart';
import 'package:nexora_mobile/src/features/events/event_detail_screen.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/features/events/event_attendees_screen.dart';
import 'package:nexora_mobile/src/models/event.dart';

import 'event_detail_owner_receipt_test.dart' as detail;
import 'support/harness.dart';

const target = '00000000-0000-4000-8000-000000000acc';
const second = '00000000-0000-4000-8000-000000000acd';
const third = '00000000-0000-4000-8000-000000000ace';
const cohostPath = '${detail.path}/cohosts';
const cursor = 'opaque+/signed==';
Map<String, Object?> event({
  String actor = 'u-me',
  List<String> cohosts = const [],
  bool manager = true,
  String? link = detail.join,
}) => {
  ...detail.event(manager: manager, link: link),
  'hostId': actor,
  'cohostIds': cohosts,
};
Map<String, Object?> row(
  String id, {
  String name = 'Visible attendee',
  String status = 'GOING',
}) => {
  'userId': id,
  'handle': 'visible-$id',
  'displayName': name,
  'status': status,
  'invited': false,
  'respondedAt': '2026-12-20T09:00:00Z',
};
Map<String, Object?> page(List<Object?> items, {String? next}) => {
  'items': items,
  'nextCursor': next,
  'totalCount': null,
};
Future<TestHarness> fixture({
  String actor = 'u-me',
  Map<String, Object?>? current,
}) async {
  final h = TestHarness();
  h.backend
    ..on('GET', '/api/v1/users/me', (_) => {...viewerProfile, 'userId': actor})
    ..on('GET', detail.path, (_) => current ?? event())
    ..on('GET', detail.roster, (_) => page([row(target)]));
  await h.boot();
  return h;
}

Future<void> open(WidgetTester t, TestHarness h) async {
  await pumpScreen(t, h, const EventAttendeesScreen(eventId: detail.id));
  await t.pumpAndSettle();
}

Finder menu(String id) => find.byKey(ValueKey('event-cohost-menu-$id'));
Future<void> choose(WidgetTester t, String id, String action) async {
  await t.ensureVisible(menu(id));
  await t.tap(menu(id));
  await t.pumpAndSettle();
  await t.tap(find.text(action));
  await t.pumpAndSettle();
}

void main() {
  test(
    'native cohost POST/DELETE200 exact host and desired membership, no malformed receipt',
    () async {
      final h = await fixture();
      final s = h.services.events;
      final base = await s.byIdExact(detail.id);
      h.backend.on('POST', cohostPath, (r) {
        expect(jsonDecode(r.body), {'userId': target});
        return event(cohosts: [target]);
      });
      final receipt = await s.changeCohostExact(
        base,
        actor: 'u-me',
        userId: target,
        add: true,
      );
      expect(receipt.cohostIds, [target]);
      h.backend.on('DELETE', '$cohostPath/$target', (_) => event());
      expect(
        (await s.changeCohostExact(
          receipt,
          actor: 'u-me',
          userId: target,
          add: false,
        )).cohostIds,
        isEmpty,
      );
      h.backend.on('POST', cohostPath, (_) => event(cohosts: [target, target]));
      await expectLater(
        s.changeCohostExact(base, actor: 'u-me', userId: target, add: true),
        throwsFormatException,
      );
      h.backend.on(
        'POST',
        cohostPath,
        (_) => event(actor: 'wrong-host', cohosts: [target]),
      );
      await expectLater(
        s.changeCohostExact(base, actor: 'u-me', userId: target, add: true),
        throwsFormatException,
      );
      expect(h.backend.calls('POST', cohostPath), hasLength(3));
      await expectLater(
        s.changeCohostExact(
          base,
          actor: 'wrong-owner',
          userId: target,
          add: true,
        ),
        throwsFormatException,
      );
      expect(h.backend.calls('POST', cohostPath), hasLength(3));
    },
  );

  testWidgets(
    'host sees only visible eligible RSVP add and existing cohost removal; exact selected signed continuation',
    (t) async {
      final h = await fixture(current: event(cohosts: [second]));
      final l = await english();
      h.backend.on(
        'GET',
        detail.roster,
        (r) => r.url.queryParameters['cursor'] == null
            ? page([
                row(third, status: 'NOT_GOING', name: 'Declined non-cohost'),
              ], next: cursor)
            : page([
                row(target, status: 'INTERESTED', name: 'Interested candidate'),
                row(second, status: 'NOT_GOING', name: 'Existing cohost'),
              ]),
      );
      h.backend.on('POST', cohostPath, (r) {
        expect(jsonDecode(r.body), {'userId': target});
        h.backend.on(
          'GET',
          detail.path,
          (_) => event(cohosts: [second, target]),
        );
        return event(cohosts: [second, target]);
      });
      await open(t, h);
      expect(menu(third), findsNothing);
      await t.tap(find.text(l.ownListLoadMore));
      await t.pumpAndSettle();
      expect(menu(second), findsOneWidget);
      expect(menu(target), findsOneWidget);
      await choose(t, target, l.eventCohostAdd);
      expect(find.text(l.actionConfirm), findsOneWidget);
      expect(h.backend.calls('POST', cohostPath), isEmpty);
      await t.tap(find.text(l.actionConfirm));
      await t.pumpAndSettle();
      expect(h.backend.calls('POST', cohostPath), hasLength(1));
      expect(
        h.backend
            .calls('GET', detail.roster)
            .where((r) => r.url.queryParameters['cursor'] == cursor),
        hasLength(2),
      );
      expect(find.text(l.eventCohostAdded), findsOneWidget);
    },
  );

  testWidgets(
    'fresh selected attendee no longer eligible: no send, review only',
    (t) async {
      final h = await fixture();
      final l = await english();
      await open(t, h);
      await choose(t, target, l.eventCohostAdd);
      h.backend.on(
        'GET',
        detail.roster,
        (_) => page([row(target, status: 'NOT_GOING')]),
      );
      await t.tap(find.text(l.actionConfirm));
      await t.pumpAndSettle();
      expect(find.text(l.eventDetailReviewTitle), findsOneWidget);
      expect(h.backend.calls('POST', cohostPath), isEmpty);
      expect(find.text('Visible attendee'), findsNothing);
    },
  );

  testWidgets(
    'host removal exact selected native DELETE200 even declined; unknown receipt retires without replay',
    (t) async {
      final h = await fixture(current: event(cohosts: [target]));
      final l = await english();
      h.backend.on(
        'GET',
        detail.roster,
        (_) => page([row(target, status: 'NOT_GOING')]),
      );
      h.backend.on(
        'DELETE',
        '$cohostPath/$target',
        (_) => event(cohosts: [target]),
      );
      await open(t, h);
      await choose(t, target, l.eventCohostRemove);
      await t.tap(find.text(l.actionConfirm));
      await t.pumpAndSettle();
      expect(h.backend.calls('DELETE', '$cohostPath/$target'), hasLength(1));
      expect(find.text(l.eventDetailReviewTitle), findsOneWidget);
      expect(find.text('Visible attendee'), findsNothing);
      h.backend.on('GET', detail.path, (_) => event());
      await t.tap(find.text(l.eventDetailReviewCurrent));
      await t.pumpAndSettle();
      expect(h.backend.calls('DELETE', '$cohostPath/$target'), hasLength(1));
      expect(find.text(l.eventCohostRemoved), findsNothing);
    },
  );

  testWidgets(
    'old owner confirmation retires name and cannot dispatch as replacement owner',
    (t) async {
      final h = await fixture();
      final l = await english();
      await open(t, h);
      await choose(t, target, l.eventCohostAdd);
      expect(find.textContaining('Visible attendee'), findsWidgets);
      await detail.replace(h);
      h.backend.on('GET', detail.roster, (_) => http.Response('{}', 404));
      await t.pumpAndSettle();
      expect(find.textContaining('Visible attendee'), findsNothing);
      expect(find.text(l.actionConfirm), findsNothing);
      expect(h.backend.calls('POST', cohostPath), isEmpty);
    },
  );

  testWidgets(
    'current cohost has self step-down only; exact receipt retires roster immediately',
    (t) async {
      final h = await fixture(
        actor: target,
        current: event(actor: second, cohosts: [target]),
      );
      final l = await english();
      h.backend.on(
        'GET',
        detail.roster,
        (_) => page([row(third, name: 'Private other attendee')]),
      );
      final delayed = Completer<Object?>();
      h.backend.on('DELETE', '$cohostPath/$target', (_) => delayed.future);
      await open(t, h);
      expect(menu(third), findsNothing);
      await t.tap(find.byKey(const Key('event-cohost-step-down')));
      await t.pumpAndSettle();
      await t.tap(find.text(l.actionConfirm));
      await t.pump();
      expect(find.text('Private other attendee'), findsNothing);
      delayed.complete(event(actor: second, manager: false, link: null));
      await t.pumpAndSettle();
      expect(find.text(l.eventCohostNoRosterTitle), findsOneWidget);
      expect(h.backend.calls('GET', detail.roster), hasLength(1));
      expect(h.backend.calls('DELETE', '$cohostPath/$target'), hasLength(1));
    },
  );

  testWidgets(
    'ambiguous self step-down current review reads event first; lost authority never rereads roster',
    (t) async {
      final h = await fixture(
        actor: target,
        current: event(actor: second, cohosts: [target]),
      );
      final l = await english();
      h.backend.on(
        'DELETE',
        '$cohostPath/$target',
        (_) => http.Response('{}', 503),
      );
      await open(t, h);
      await t.tap(find.byKey(const Key('event-cohost-step-down')));
      await t.pumpAndSettle();
      await t.tap(find.text(l.actionConfirm));
      await t.pumpAndSettle();
      expect(find.text(l.eventDetailReviewTitle), findsOneWidget);
      h.backend.on(
        'GET',
        detail.path,
        (_) => event(actor: second, manager: false, link: null),
      );
      await t.tap(find.text(l.eventDetailReviewCurrent));
      await t.pumpAndSettle();
      expect(find.text(l.eventCohostNoRosterTitle), findsOneWidget);
      expect(h.backend.calls('GET', detail.roster), hasLength(1));
      expect(h.backend.calls('DELETE', '$cohostPath/$target'), hasLength(1));
    },
  );

  test(
    'cohost exact self removal requires current own membership and excludes manager after removal',
    () async {
      final h = await fixture(
        actor: target,
        current: event(actor: second, cohosts: [target]),
      );
      final s = h.services.events,
          base = Event.fromJson(event(actor: second, cohosts: [target]));
      h.backend.on(
        'DELETE',
        '$cohostPath/$target',
        (_) => event(actor: second, manager: false, link: null),
      );
      final receipt = await s.changeCohostExact(
        base,
        actor: target,
        userId: target,
        add: false,
      );
      expect(receipt.canManage, isFalse);
      expect(receipt.cohostIds, isEmpty);
      await expectLater(
        s.changeCohostExact(base, actor: target, userId: third, add: true),
        throwsFormatException,
      );
    },
  );
  testWidgets(
    'opening host roster retires underlying gated link; confirmed own stepdown returns fresh nonmanager detail',
    (t) async {
      final current = {
        ...event(actor: second, cohosts: [target]),
        'viewerRsvp': 'INTERESTED',
      };
      final h = await fixture(actor: target, current: current);
      final l = await english();
      h.backend.on('GET', '${detail.path}/discussion', (_) => page([]));
      h.backend.on('DELETE', '$cohostPath/$target', (_) {
        final receipt = {
          ...event(actor: second, manager: false, link: null),
          'viewerRsvp': 'INTERESTED',
        };
        h.backend.on('GET', detail.path, (_) => receipt);
        return receipt;
      });
      final router = GoRouter(
        routes: [
          GoRoute(
            path: '/',
            builder: (_, _) => const EventDetailScreen(eventId: detail.id),
          ),
          GoRoute(
            path: '/e/${detail.id}/attendees',
            builder: (_, _) => const EventAttendeesScreen(eventId: detail.id),
          ),
        ],
      );
      addTearDown(router.dispose);
      await t.pumpWidget(
        NexoraScope(
          services: h.services,
          child: MaterialApp.router(
            theme: nexoraLightTheme,
            locale: const Locale('en'),
            localizationsDelegates: const [
              L10n.delegate,
              GlobalMaterialLocalizations.delegate,
              GlobalWidgetsLocalizations.delegate,
              GlobalCupertinoLocalizations.delegate,
            ],
            supportedLocales: L10n.supportedLocales,
            routerConfig: router,
          ),
        ),
      );
      await t.pumpAndSettle();
      expect(find.text(detail.join), findsOneWidget);
      final open = find.byKey(const Key('event-attendees-all'));
      await t.ensureVisible(open);
      await t.tap(open);
      await t.pumpAndSettle();
      expect(find.text(detail.join, skipOffstage: false), findsNothing);
      await t.tap(find.byKey(const Key('event-cohost-step-down')));
      await t.pumpAndSettle();
      await t.tap(find.text(l.actionConfirm));
      await t.pumpAndSettle();
      expect(find.text(l.eventCohostNoRosterTitle), findsOneWidget);
      await t.tap(find.text(l.eventCohostBackToEvent));
      await t.pumpAndSettle();
      expect(find.text(detail.join, skipOffstage: false), findsNothing);
      expect(find.byKey(const Key('event-attendees-all')), findsNothing);
    },
  );

  testWidgets(
    'definitive continuation denial retires authorized prior attendee rows',
    (t) async {
      final h = await fixture();
      final l = await english();
      h.backend.on(
        'GET',
        detail.roster,
        (r) => r.url.queryParameters['cursor'] == null
            ? page([row(target)], next: cursor)
            : http.Response('{}', 403),
      );
      await open(t, h);
      expect(find.text('Visible attendee'), findsOneWidget);
      await t.tap(find.text(l.ownListLoadMore));
      await t.pumpAndSettle();
      expect(find.text('Visible attendee'), findsNothing);
      expect(menu(target), findsNothing);
      expect(find.text(l.eventAttendeesEmptyTitle), findsNothing);
    },
  );
}
