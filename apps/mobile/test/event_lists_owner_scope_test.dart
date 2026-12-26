import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/events/events_screen.dart';
import 'package:nexora_mobile/src/features/home/home_shell.dart';
import 'package:nexora_mobile/src/widgets/states.dart';

import 'support/harness.dart';

const upcoming = '/api/v1/events';
const mine = '$upcoming/mine';
const invites = '$upcoming/invitations';
const oldId = '00000000-0000-4000-8000-000000000831';
const newId = '00000000-0000-4000-8000-000000000832';
const cursor = 'opaque+/events==';

Map<String, Object?> item(
  String id,
  String title, {
  String host = 'u-me',
  String? rsvp,
  bool invited = false,
  String state = 'SCHEDULED',
}) => {
  'id': id,
  'title': title,
  'hostId': host,
  'startsAt': '2027-01-01T09:00:00Z',
  'online': false,
  'visibility': 'PUBLIC',
  'state': state,
  'viewerRsvp': rsvp,
  'viewerInvited': invited,
  'canManage': host == 'u-me',
  'goingCount': 1,
  'interestedCount': 0,
  'cohostIds': <String>[],
};
Map<String, Object?> page(List<Object?> rows, {String? next}) => {
  'items': rows,
  'nextCursor': next,
  'totalCount': null,
};
Future<TestHarness> fixture() async {
  final h = TestHarness();
  h.backend
    ..on('GET', upcoming, (_) => page([]))
    ..on('GET', mine, (_) => page([]))
    ..on('GET', invites, (_) => page([]));
  await h.boot();
  return h;
}

Future<void> replace(TestHarness h) async {
  h.backend.on(
    'GET',
    '/api/v1/users/me',
    (_) => {...viewerProfile, 'userId': 'replacement-event-owner'},
  );
  await h.services.session.adoptSession(
    const TokenPair(
      accessToken: 'new-event-list-owner',
      refreshToken: 'new-refresh',
    ),
  );
}

void main() {
  test(
    'actual all event list Page envelopes, own standing and raw cursor do not invent completeness',
    () async {
      final h = await fixture();
      final service = h.services.events;
      for (final invalid in [
        [],
        {'items': [], 'nextCursor': null},
        {'items': [], 'totalCount': null},
        page([], next: cursor),
      ]) {
        h.backend.on('GET', upcoming, (_) => invalid);
        await expectLater(service.discover(cursor: cursor), throwsA(anything));
      }
      h.backend.on('GET', upcoming, (r) {
        expect(r.url.queryParameters['cursor'], cursor);
        return page([], next: 'next+/==');
      });
      expect((await service.discover(cursor: cursor)).nextCursor, 'next+/==');
      h.backend.on(
        'GET',
        mine,
        (_) => page([
          item(
            oldId,
            'Unrelated hosted event',
            host: 'other',
            rsvp: 'NOT_GOING',
          ),
        ]),
      );
      await expectLater(service.mine(owner: 'u-me'), throwsA(anything));
      h.backend.on(
        'GET',
        mine,
        (_) => page([
          item(oldId, 'Own hosted'),
          item(newId, 'Own going', host: 'other', rsvp: 'GOING'),
        ]),
      );
      expect(
        (await service.mine(owner: 'u-me', limit: 1)).items,
        hasLength(2),
      ); // legacy bounded merge
      h.backend.on(
        'GET',
        invites,
        (_) => page([item(oldId, 'Uninvited event', host: 'other')]),
      );
      await expectLater(service.invitations(), throwsA(anything));
      h.backend.on(
        'GET',
        invites,
        (_) => page([
          item(oldId, 'Current invitation', host: 'other', invited: true),
        ]),
      );
      expect((await service.invitations()).items.single.viewerInvited, isTrue);
    },
  );

  testWidgets(
    'explicit empty upcoming continuation forwards raw signed cursor and no false empty',
    (t) async {
      final h = await fixture();
      final l = await english();
      h.backend.on(
        'GET',
        upcoming,
        (r) => r.url.queryParameters['cursor'] == null
            ? page([], next: cursor)
            : page([item(newId, 'Current upcoming fixture')]),
      );
      await pumpScreen(t, h, const EventsScreen());
      await t.pumpAndSettle();
      expect(find.text(l.eventListEmptyTitle), findsNothing);
      await t.tap(find.text(l.ownListLoadMore));
      await t.pumpAndSettle();
      expect(find.text('Current upcoming fixture'), findsOneWidget);
      expect(
        h.backend.calls('GET', upcoming).last.url.queryParameters['cursor'],
        cursor,
      );
    },
  );

  testWidgets(
    'late previous owner Yours page cannot appear in replacement current list',
    (t) async {
      final h = await fixture();
      final l = await english();
      final held = Completer<Object?>();
      h.backend.on('GET', mine, (_) => held.future);
      await pumpScreen(t, h, const EventsScreen(initialTab: 1));
      await t.pump();
      h.backend.on(
        'GET',
        mine,
        (_) => page([
          item(newId, 'Replacement own event', host: 'replacement-event-owner'),
        ]),
      );
      await replace(h);
      await t.pumpAndSettle();
      held.complete(page([item(oldId, 'Late old hosted event')]));
      await t.pumpAndSettle();
      expect(find.text('Replacement own event'), findsOneWidget);
      expect(find.text('Late old hosted event'), findsNothing);
      expect(find.text(l.eventListCurrentViewNote), findsOneWidget);
    },
  );

  testWidgets(
    'late old invitation Page retires across replacement and current bounded absence not complete history',
    (t) async {
      final h = await fixture();
      final l = await english();
      final held = Completer<Object?>();
      h.backend.on('GET', invites, (_) => held.future);
      await pumpScreen(t, h, const EventsScreen(initialTab: 2));
      await t.pump();
      h.backend.on('GET', invites, (_) => page([]));
      await replace(h);
      await t.pumpAndSettle();
      held.complete(
        page([
          item(oldId, 'Old private invitation', host: 'other', invited: true),
        ]),
      );
      await t.pumpAndSettle();
      expect(find.text('Old private invitation'), findsNothing);
      expect(find.text(l.eventListInvitesEmptyTitle), findsOneWidget);
      expect(find.text(l.eventListCurrentViewNote), findsOneWidget);
    },
  );

  testWidgets(
    'malformed invitation array is error, not a claimed no-invitation state',
    (t) async {
      final h = await fixture();
      final l = await english();
      h.backend.on('GET', invites, (_) => <Object>[]);
      await pumpScreen(t, h, const EventsScreen(initialTab: 2));
      await t.pumpAndSettle();
      expect(find.text(l.eventListInvitesEmptyTitle), findsNothing);
      expect(find.byType(ErrorStateView), findsOneWidget);
    },
  );

  testWidgets(
    'raw future-compatible signed Yours and Invitations continuations obey current selected tab',
    (t) async {
      final h = await fixture();
      final l = await english();
      h.backend
        ..on(
          'GET',
          mine,
          (r) => r.url.queryParameters['cursor'] == null
              ? page([], next: cursor)
              : page([item(oldId, 'Continued own event', state: 'COMPLETED')]),
        )
        ..on(
          'GET',
          invites,
          (r) => r.url.queryParameters['cursor'] == null
              ? page([], next: cursor)
              : page([
                  item(
                    newId,
                    'Continued invitation',
                    host: 'other',
                    invited: true,
                  ),
                ]),
        );
      await pumpScreen(t, h, const EventsScreen(initialTab: 1));
      await t.pumpAndSettle();
      await t.tap(find.text(l.ownListLoadMore));
      await t.pumpAndSettle();
      expect(find.text('Continued own event'), findsOneWidget);
      expect(
        h.backend.calls('GET', mine).last.url.queryParameters['cursor'],
        cursor,
      );
      await t.tap(find.widgetWithText(Tab, l.communitiesInvitations));
      await t.pumpAndSettle();
      expect(find.text(l.eventListInvitesEmptyTitle), findsNothing);
      await t.tap(find.text(l.ownListLoadMore));
      await t.pumpAndSettle();
      expect(find.text('Continued invitation'), findsOneWidget);
      expect(
        h.backend.calls('GET', invites).last.url.queryParameters['cursor'],
        cursor,
      );
    },
  );

  testWidgets(
    'covered own events retire without offstage reload and fresh return fetches current list',
    (t) async {
      final h = TestHarness();
      h.backend
        ..on(
          'GET',
          '/api/v1/feed',
          (_) => {'items': <Object>[], 'nextCursor': null},
        )
        ..on('GET', mine, (_) => page([item(oldId, 'Old own event fixture')]))
        ..on('GET', upcoming, (_) => page([]))
        ..on('GET', invites, (_) => page([]))
        ..on(
          'GET',
          '$upcoming/$oldId',
          (_) => item(oldId, 'Current event detail'),
        )
        ..on('GET', '$upcoming/$oldId/attendees', (_) => page([]))
        ..on('GET', '$upcoming/$oldId/discussion', (_) => page([]));
      await bootApp(t, h);
      await t.pumpAndSettle();
      final router = GoRouter.of(t.element(find.byType(HomeShell)));
      unawaited(router.push('/events?tab=mine'));
      await t.pumpAndSettle();
      expect(find.text('Old own event fixture'), findsOneWidget);
      unawaited(router.push('/e/$oldId'));
      await t.pumpAndSettle();
      final readsBefore = h.backend.calls('GET', mine).length;
      const count = '/api/v1/notifications/unread-count';
      var reads = 0;
      h.backend
        ..on(
          'GET',
          count,
          (_) => ++reads == 1
              ? FakeBackend.json({
                  'error': {'code': 'UNAUTHORIZED'},
                }, 401)
              : {'count': 2},
        )
        ..on(
          'POST',
          '/api/v1/auth/refresh',
          (_) => {
            'accessToken': 'same-owner-rotated',
            'refreshToken': 'new-refresh',
          },
        )
        ..on(
          'GET',
          mine,
          (_) => page([item(newId, 'Fresh returned own event fixture')]),
        );
      await h.services.api.get(count);
      await t.pumpAndSettle();
      expect(h.backend.calls('GET', mine), hasLength(readsBefore));
      expect(
        find.text('Old own event fixture', skipOffstage: false),
        findsNothing,
      );
      router.pop();
      await t.pumpAndSettle();
      expect(find.text('Fresh returned own event fixture'), findsOneWidget);
      expect(h.backend.calls('GET', mine), hasLength(readsBefore + 1));
    },
  );
}
