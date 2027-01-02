import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:nexora_mobile/src/features/events/event_attendees_screen.dart';
import 'package:nexora_mobile/src/features/events/event_detail_screen.dart';
import 'package:nexora_mobile/src/l10n/generated/app_localizations.dart';
import 'package:nexora_mobile/src/router.dart';
import 'package:nexora_mobile/src/services/services.dart';
import 'package:nexora_mobile/src/theme/theme.dart';

import 'event_roster_discussion_scope_test.dart' as existing;
import 'support/harness.dart';

const eventId = existing.eventId;
const roster = existing.roster;
const discussion = existing.discussion;
const cursor = existing.cursor;
const one = existing.postId;
const two = existing.second;

Object failure(int status, String code) => FakeBackend.json({
  'error': {'code': code, 'message': 'Synthetic current read error'},
}, status);

Future<GoRouter> open(
  WidgetTester t,
  TestHarness h,
  String path, {
  Locale locale = const Locale('en'),
}) async {
  addTearDown(h.services.dispose);
  final router = buildRouter(h.services);
  addTearDown(router.dispose);
  router.go(path);
  await t.pumpWidget(
    NexoraScope(
      services: h.services,
      child: MaterialApp.router(
        theme: nexoraLightTheme,
        locale: locale,
        localizationsDelegates: L10n.localizationsDelegates,
        supportedLocales: L10n.supportedLocales,
        routerConfig: router,
      ),
    ),
  );
  await t.pumpAndSettle();
  return router;
}

Future<void> tap(WidgetTester t, Finder finder) async {
  await t.ensureVisible(finder);
  await t.pumpAndSettle();
  expect(finder.hitTestable(), findsOneWidget);
  await t.tap(finder);
  await t.pumpAndSettle();
}

void main() {
  testWidgets(
    'registered attendee filter retries transient cursor, then explicitly reloads from start and keeps prior row on refresh failure',
    (t) async {
      final h = await existing.fixture();
      final cursors = <String?>[];
      var attempts = 0, firstPages = 0;
      h.backend.on('GET', roster, (r) {
        final q = r.url.queryParameters;
        if (q['status'] != 'GOING') return existing.page([]);
        final supplied = q['cursor'];
        cursors.add(supplied);
        expect(q['limit'], '50');
        if (supplied == null) {
          expect(q, {'limit': '50', 'status': 'GOING'});
          return switch (++firstPages) {
            1 => existing.page([
              existing.attendee(one, 'Prior going'),
            ], next: cursor),
            2 => failure(503, 'DEPENDENCY_UNAVAILABLE'),
            _ => existing.page([existing.attendee(two, 'Current going')]),
          };
        }
        expect(q, {'limit': '50', 'status': 'GOING', 'cursor': cursor});
        return switch (++attempts) {
          1 => failure(503, 'DEPENDENCY_UNAVAILABLE'),
          2 => failure(429, 'RATE_LIMITED'),
          _ => failure(400, 'INVALID_CURSOR'),
        };
      });
      await open(t, h, '/e/$eventId/attendees');
      expect(find.byType(EventAttendeesScreen), findsOneWidget);
      final l = await english();
      await tap(t, find.widgetWithText(ChoiceChip, l.eventsGoing));
      await tap(t, find.text(l.ownListLoadMore));
      await tap(t, find.text(l.stateLoadMoreFailed));
      await tap(t, find.text(l.stateLoadMoreFailed));
      expect(cursors, [null, cursor, cursor, cursor]);
      expect(find.text('Prior going'), findsOneWidget);
      expect(find.text(l.eventAttendeesEmptyTitle), findsNothing);
      final reload = find.text(l.communityOwnPendingRefresh);
      await tap(t, reload);
      expect(cursors, [null, cursor, cursor, cursor, null]);
      expect(find.text('Prior going'), findsOneWidget);
      expect(find.text(l.eventAttendeesEmptyTitle), findsNothing);
      await tap(t, reload);
      expect(cursors, [null, cursor, cursor, cursor, null, null]);
      expect(find.text('Prior going'), findsNothing);
      expect(find.text('Current going'), findsOneWidget);
      expect(find.text(l.eventsGoing), findsWidgets);
      expect(
        h.backend.calls('POST', '/api/v1/events/$eventId/cohosts'),
        isEmpty,
      );
    },
  );

  testWidgets(
    'registered event discussion retains unsent draft and visible rows through expired cursor and failed refresh',
    (t) async {
      final h = await existing.fixture();
      final cursors = <String?>[];
      var attempts = 0, firstPages = 0;
      h.backend.on('GET', discussion, (r) {
        final q = r.url.queryParameters;
        final supplied = q['cursor'];
        cursors.add(supplied);
        if (supplied == null) {
          expect(q, {'limit': '20'});
          return switch (++firstPages) {
            1 => existing.page([
              existing.post(one, 'Prior discussion entry', own: false),
            ], next: cursor),
            2 => failure(503, 'DEPENDENCY_UNAVAILABLE'),
            _ => existing.page([
              existing.post(two, 'Current discussion entry', own: false),
            ]),
          };
        }
        expect(q, {'limit': '20', 'cursor': cursor});
        return switch (++attempts) {
          1 => failure(503, 'DEPENDENCY_UNAVAILABLE'),
          2 => failure(429, 'RATE_LIMITED'),
          _ => failure(400, 'INVALID_CURSOR'),
        };
      });
      await open(t, h, '/e/$eventId?focus=discussion');
      expect(find.byType(EventDetailScreen), findsOneWidget);
      final l = await english();
      final composer = find.byKey(const Key('event-discussion-composer'));
      await t.ensureVisible(composer);
      await t.enterText(composer, 'Unsent synthetic draft');
      await t.pump();
      await tap(t, find.byKey(const Key('event-discussion-more')));
      await tap(t, find.text(l.stateLoadMoreFailed));
      await tap(t, find.text(l.stateLoadMoreFailed));
      expect(cursors, [null, cursor, cursor, cursor]);
      expect(find.text('Prior discussion entry'), findsOneWidget);
      expect(find.text(l.eventDiscussionEmptyTitle), findsNothing);
      final reload = find.text(l.eventDiscussionRefreshCurrent);
      await tap(t, reload);
      expect(cursors, [null, cursor, cursor, cursor, null]);
      expect(find.text('Prior discussion entry'), findsOneWidget);
      expect(
        t.widget<TextField>(composer).controller!.text,
        'Unsent synthetic draft',
      );
      await tap(t, reload);
      expect(cursors, [null, cursor, cursor, cursor, null, null]);
      expect(find.text('Prior discussion entry'), findsNothing);
      expect(find.text('Current discussion entry'), findsOneWidget);
      expect(
        t.widget<TextField>(composer).controller!.text,
        'Unsent synthetic draft',
      );
      expect(h.backend.calls('POST', discussion), isEmpty);
    },
  );

  for (final isRoster in [true, false]) {
    testWidgets(
      'empty ${isRoster ? 'roster' : 'discussion'} cursor is not falsely terminal after rejection',
      (t) async {
        final h = await existing.fixture();
        var first = 0;
        final path = isRoster ? roster : discussion;
        final cursors = <String?>[];
        h.backend.on('GET', path, (r) {
          if (isRoster && r.url.queryParameters['status'] != 'INTERESTED') {
            return existing.page([]);
          }
          final supplied = r.url.queryParameters['cursor'];
          cursors.add(supplied);
          if (supplied != null) return failure(400, 'INVALID_CURSOR');
          return existing.page([], next: ++first == 1 ? cursor : null);
        });
        await open(
          t,
          h,
          isRoster ? '/e/$eventId/attendees' : '/e/$eventId?focus=discussion',
        );
        final l = await english();
        if (isRoster) {
          await tap(t, find.widgetWithText(ChoiceChip, l.eventsInterested));
        }
        final empty = isRoster
            ? l.eventAttendeesEmptyTitle
            : l.eventDiscussionEmptyTitle;
        final more = isRoster
            ? find.text(l.ownListLoadMore)
            : find.byKey(const Key('event-discussion-more'));
        expect(find.text(empty), findsNothing);
        await tap(t, more);
        expect(cursors, [null, cursor]);
        expect(find.text(empty), findsNothing);
        await tap(
          t,
          find.byKey(
            Key(isRoster ? 'event-roster-reload' : 'event-discussion-reload'),
          ),
        );
        expect(cursors, [null, cursor, null]);
        expect(find.text(empty), findsOneWidget);
      },
    );
  }

  testWidgets(
    'filtered roster replacement ignores the held fresh reload of an earlier filter',
    (t) async {
      final h = await existing.fixture();
      final held = Completer<Object?>();
      var goingFirst = 0;
      h.backend.on('GET', roster, (r) {
        final params = r.url.queryParameters;
        if (params['status'] == 'GOING') {
          if (params['cursor'] != null) return failure(400, 'INVALID_CURSOR');
          if (++goingFirst == 1) {
            return existing.page([
              existing.attendee(one, 'Prior filtered going'),
            ], next: cursor);
          }
          return held.future;
        }
        if (params['status'] == 'INTERESTED') {
          return existing.page([
            existing.attendee(two, 'Current interested', status: 'INTERESTED'),
          ]);
        }
        return existing.page([]);
      });
      await open(t, h, '/e/$eventId/attendees');
      final l = await english();
      await tap(t, find.widgetWithText(ChoiceChip, l.eventsGoing));
      await tap(t, find.text(l.ownListLoadMore));
      await t.tap(find.byKey(const Key('event-roster-reload')));
      await t.pump();
      expect(goingFirst, 2);
      expect(find.text('Prior filtered going'), findsOneWidget);
      await tap(t, find.widgetWithText(ChoiceChip, l.eventsInterested));
      held.complete(
        existing.page([existing.attendee(one, 'Late previous filter')]),
      );
      await t.pumpAndSettle();
      expect(find.text('Prior filtered going'), findsNothing);
      expect(find.text('Late previous filter'), findsNothing);
      expect(find.text('Current interested'), findsOneWidget);
      expect(find.byKey(const Key('event-roster-reload')), findsNothing);
    },
  );

  for (final isRoster in [true, false]) {
    testWidgets(
      'definitive fresh ${isRoster ? 'roster' : 'discussion'} denial retires prior visible rows',
      (t) async {
        final h = await existing.fixture();
        var first = 0;
        h.backend.on('GET', isRoster ? roster : discussion, (r) {
          if (isRoster && r.url.queryParameters['status'] != 'GOING') {
            return existing.page([]);
          }
          if (r.url.queryParameters['cursor'] != null) {
            return failure(400, 'INVALID_CURSOR');
          }
          if (++first > 1) return failure(404, 'NOT_FOUND');
          return existing.page([
            isRoster
                ? existing.attendee(one, 'Retired roster entry')
                : existing.post(one, 'Retired discussion entry', own: false),
          ], next: cursor);
        });
        await open(
          t,
          h,
          isRoster ? '/e/$eventId/attendees' : '/e/$eventId?focus=discussion',
        );
        final l = await english();
        if (isRoster) {
          await tap(t, find.widgetWithText(ChoiceChip, l.eventsGoing));
        }
        final prior = isRoster
            ? 'Retired roster entry'
            : 'Retired discussion entry';
        expect(find.text(prior), findsOneWidget);
        await tap(
          t,
          isRoster
              ? find.text(l.ownListLoadMore)
              : find.byKey(const Key('event-discussion-more')),
        );
        await tap(
          t,
          find.byKey(
            Key(isRoster ? 'event-roster-reload' : 'event-discussion-reload'),
          ),
        );
        expect(find.text(prior), findsNothing);
        expect(find.text(l.stateErrorTitle), findsOneWidget);
        expect(
          find.byKey(
            Key(isRoster ? 'event-roster-reload' : 'event-discussion-reload'),
          ),
          findsNothing,
        );
      },
    );
  }

  testWidgets(
    'old-owner held fresh discussion reload cannot enter replacement event projection',
    (t) async {
      final h = await existing.fixture();
      final held = Completer<Object?>();
      var first = 0;
      h.backend.on('GET', discussion, (r) {
        if (r.url.queryParameters['cursor'] != null) {
          return failure(400, 'INVALID_CURSOR');
        }
        return switch (++first) {
          1 => existing.page([
            existing.post(one, 'Old owner discussion', own: false),
          ], next: cursor),
          2 => held.future,
          _ => existing.page([
            existing.post(two, 'Replacement discussion', own: false),
          ]),
        };
      });
      await open(t, h, '/e/$eventId?focus=discussion');
      final composer = find.byKey(const Key('event-discussion-composer'));
      await t.ensureVisible(composer);
      await t.enterText(composer, 'Old owner unsent draft');
      await t.pump();
      await tap(t, find.byKey(const Key('event-discussion-more')));
      final reload = find.byKey(const Key('event-discussion-reload'));
      await t.ensureVisible(reload);
      await t.pumpAndSettle();
      await t.tap(reload);
      await t.pump();
      expect(first, 2);
      await existing.replace(h);
      await t.pumpAndSettle();
      held.complete(
        existing.page([
          existing.post(one, 'Late old owner discussion', own: false),
        ]),
      );
      await t.pumpAndSettle();
      expect(find.text('Old owner discussion'), findsNothing);
      expect(find.text('Late old owner discussion'), findsNothing);
      expect(find.text('Old owner unsent draft'), findsNothing);
      expect(find.text('Replacement discussion'), findsOneWidget);
      expect(find.byKey(const Key('event-discussion-reload')), findsNothing);
    },
  );

  for (final (status, code) in [(403, 'FORBIDDEN'), (404, 'NOT_FOUND')]) {
    testWidgets(
      'definitive direct discussion continuation $status retires old rows and only permits an explicit fresh read',
      (t) async {
        final h = await existing.fixture();
        final cursors = <String?>[];
        var first = 0;
        h.backend.on('GET', discussion, (r) {
          final supplied = r.url.queryParameters['cursor'];
          cursors.add(supplied);
          if (supplied != null) return failure(status, code);
          return ++first == 1
              ? existing.page([
                  existing.post(one, 'Visible prior entry', own: false),
                ], next: cursor)
              : existing.page([
                  existing.post(two, 'Fresh authorized entry', own: false),
                ]);
        });
        await open(t, h, '/e/$eventId?focus=discussion');
        final l = await english();
        final composer = find.byKey(const Key('event-discussion-composer'));
        await t.ensureVisible(composer);
        await t.enterText(composer, 'Current unsent draft');
        await t.pump();
        await tap(t, find.byKey(const Key('event-discussion-more')));
        expect(cursors, [null, cursor]);
        expect(find.text('Visible prior entry'), findsNothing);
        expect(find.text(l.stateErrorTitle), findsOneWidget);
        expect(find.text(l.stateLoadMoreFailed), findsNothing);
        expect(
          t.widget<TextField>(composer).controller!.text,
          'Current unsent draft',
        );
        await tap(t, find.text(l.actionRetry));
        expect(cursors, [null, cursor, null]);
        expect(find.text('Fresh authorized entry'), findsOneWidget);
        expect(find.text('Visible prior entry'), findsNothing);
        expect(
          t.widget<TextField>(composer).controller!.text,
          'Current unsent draft',
        );
        expect(h.backend.calls('POST', discussion), isEmpty);
      },
    );
  }
}
