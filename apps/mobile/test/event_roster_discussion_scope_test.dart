import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/events/event_attendees_screen.dart';
import 'package:nexora_mobile/src/features/events/event_discussion_section.dart';
import 'package:nexora_mobile/src/models/event.dart';

import 'event_detail_owner_receipt_test.dart' as detail;
import 'support/harness.dart';

const eventId = '00000000-0000-4000-8000-000000000821';
const postId = '00000000-0000-4000-8000-000000000822';
const second = '00000000-0000-4000-8000-000000000823';
const discussion = '/api/v1/events/$eventId/discussion';
const roster = '/api/v1/events/$eventId/attendees';
const cursor = 'opaque+/signed==';
const localKey = 'nx_event_attempt_reviews';

Map<String, Object?> page(List<Object?> rows, {String? next}) => {
  'items': rows,
  'nextCursor': next,
  'totalCount': null,
};
Map<String, Object?> attendee(
  String id,
  String name, {
  String status = 'GOING',
}) => {
  'userId': id,
  'displayName': name,
  'handle': 'fixture-$id',
  'status': status,
  'invited': true,
  'respondedAt': '2026-12-12T09:00:00Z',
};
Map<String, Object?> post(String id, String body, {bool own = true}) => {
  'id': id,
  'authorId': own ? 'u-me' : 'other-fixture',
  'authorDisplayName': own ? 'My synthetic profile' : 'Synthetic participant',
  'body': body,
  'audience': 'FOLLOWERS',
  'kind': 'POST',
  'state': 'PUBLISHED',
  'pendingApproval': false,
  'allowReshare': false,
  'isOwn': own,
  'media': <Object>[],
  'viewerBookmarked': false,
  'canReply': true,
  'reactionCount': 0,
  'commentCount': 0,
  'shareCount': 0,
  'createdAt': '2026-12-12T09:00:00Z',
};
Event event({bool manager = false}) => Event.fromJson({
  'id': eventId,
  'hostId': 'synthetic-host',
  'title': 'Synthetic event',
  'state': 'SCHEDULED',
  'canManage': manager,
  'viewerRsvp': 'GOING',
  'viewerInvited': true,
});

Future<TestHarness> fixture({Map<String, String>? storage}) async {
  final h = TestHarness(storage: storage);
  h.backend
    ..on('GET', discussion, (_) => page([]))
    ..on('GET', roster, (_) => page([]))
    ..on(
      'GET',
      '/api/v1/events/$eventId',
      (_) => {
        ...detail.event(target: eventId, manager: true),
        'hostId': 'u-me',
      },
    );

  await h.boot();
  return h;
}

Widget thread({bool manager = false}) => Scaffold(
  body: SingleChildScrollView(
    child: Padding(
      padding: const EdgeInsets.all(16),
      child: EventDiscussionSection(event: event(manager: manager)),
    ),
  ),
);
Future<void> write(WidgetTester t, String content) async {
  await t.enterText(
    find.byKey(const Key('event-discussion-composer')),
    content,
  );
  await t.pump();
  await t.ensureVisible(find.byKey(const Key('event-discussion-post')));
  await t.tap(find.byKey(const Key('event-discussion-post')));
  await t.pump();
}

Future<void> replace(TestHarness h) async {
  h.backend.on(
    'GET',
    '/api/v1/users/me',
    (_) => {...viewerProfile, 'userId': 'replacement-discussion-owner'},
  );
  await h.services.session.adoptSession(
    const TokenPair(accessToken: 'new-thread', refreshToken: 'new-refresh'),
  );
}

Map<String, dynamic> marker(TestHarness h) =>
    ((jsonDecode(h.storage[localKey]!) as Map)['data']
            as Map)['discussion:$eventId']
        as Map<String, dynamic>;

void main() {
  test(
    'exact scoped text-only 201 canonical body, no invented event pairing or malformed receipt',
    () async {
      final h = await fixture();
      final service = h.services.posts;
      final submitted = '\u001cHello\n\n\nWorld\u001c';
      h.backend.on('POST', discussion, (r) {
        expect(jsonDecode(r.body), {
          'body': submitted,
          'mediaAssetIds': <Object>[],
        });
        return FakeBackend.json(post(postId, 'Hello\n\nWorld'), 201);
      });
      expect(
        (await service.postToEventDiscussion(
          eventId,
          submitted,
          owner: 'u-me',
        )).id,
        postId,
      );
      for (final raw in [
        FakeBackend.json(post(postId, 'Hello\n\nWorld'), 200),
        FakeBackend.json(post(postId, 'Hello\n\nWorld', own: false), 201),
        FakeBackend.json(post(postId, 'Wrong body'), 201),
        FakeBackend.json({
          ...post(postId, 'Hello\n\nWorld'),
          'media': [null],
        }, 201),
        FakeBackend.json({
          ...post(postId, 'Hello\n\nWorld'),
          'allowReshare': true,
        }, 201),
      ]) {
        h.backend.on('POST', discussion, (_) => raw);
        await expectLater(
          service.postToEventDiscussion(eventId, submitted, owner: 'u-me'),
          throwsA(anything),
        );
      }
      h.backend.on('GET', discussion, (r) {
        expect(r.url.queryParameters['cursor'], cursor);
        return page([], next: 'next+/==');
      });
      expect(
        (await service.eventDiscussion(eventId, cursor: cursor)).nextCursor,
        'next+/==',
      );
      h.backend.on('GET', discussion, (_) => page([], next: cursor));
      await expectLater(
        service.eventDiscussion(eventId, cursor: cursor),
        throwsA(anything),
      );
      h.backend.on(
        'DELETE',
        '$discussion/$postId',
        (_) => http.Response('unexpected', 204),
      );
      await expectLater(
        service.removeFromEventDiscussion(eventId, postId),
        throwsA(anything),
      );
      h.backend.on(
        'DELETE',
        '$discussion/$postId',
        (_) => http.Response('', 204),
      );
      await service.removeFromEventDiscussion(eventId, postId);
    },
  );

  testWidgets(
    'exact own post reserves immutable draft before dispatch; actual201 adds returned entry only',
    (t) async {
      final h = await fixture();
      final l = await english();
      h.backend.on('POST', discussion, (r) {
        expect(marker(h)['payload'], {'body': 'Current discussion fixture'});
        return FakeBackend.json(
          post(postId, 'Current discussion fixture'),
          201,
        );
      });
      await pumpScreen(t, h, thread());
      await t.pumpAndSettle();
      await write(t, 'Current discussion fixture');
      await t.pumpAndSettle();
      expect(find.text('Current discussion fixture'), findsOneWidget);
      expect(
        t
            .widget<TextField>(
              find.byKey(const Key('event-discussion-composer')),
            )
            .controller!
            .text,
        isEmpty,
      );
      expect(find.text(l.eventDiscussionPosted), findsOneWidget);
      expect(
        await h.services.store.readEventReview(
          'discussion:$eventId',
          viewerId: 'u-me',
        ),
        isNull,
      );
      expect(h.backend.calls('POST', discussion), hasLength(1));
    },
  );

  testWidgets(
    'ambiguous attempted discussion survives reopen, refresh is read-only and explicit local discard sends nothing',
    (t) async {
      final h = await fixture();
      final l = await english();
      h.backend.on(
        'POST',
        discussion,
        (_) => FakeBackend.json(post(postId, 'Wrong body'), 201),
      );
      await pumpScreen(t, h, thread());
      await t.pumpAndSettle();
      await write(t, 'Review-only discussion draft');
      await t.pumpAndSettle();
      expect(find.text(l.eventDiscussionReviewRequired), findsOneWidget);
      expect(
        t
            .widget<FilledButton>(
              find.byKey(const Key('event-discussion-post')),
            )
            .onPressed,
        isNull,
      );
      expect(h.backend.calls('POST', discussion), hasLength(1));
      await t.tap(find.text(l.eventDiscussionRefreshCurrent));
      await t.pumpAndSettle();
      expect(h.backend.calls('POST', discussion), hasLength(1));
      final reopened = await fixture(storage: h.storage);
      await pumpScreen(t, reopened, thread());
      await t.pumpAndSettle();
      expect(
        t
            .widget<TextField>(
              find.byKey(const Key('event-discussion-composer')),
            )
            .controller!
            .text,
        'Review-only discussion draft',
      );
      expect(find.text(l.eventDiscussionReviewRequired), findsOneWidget);
      await t.tap(
        find.widgetWithText(TextButton, l.eventDiscussionDiscardReview),
      );
      await t.pumpAndSettle();
      await t.tap(
        find.descendant(
          of: find.byType(AlertDialog),
          matching: find.widgetWithText(
            TextButton,
            l.eventDiscussionDiscardReview,
          ),
        ),
      );
      await t.pumpAndSettle();
      expect(find.text(l.eventDiscussionReviewRequired), findsNothing);
      expect(reopened.backend.calls('POST', discussion), isEmpty);
      expect(
        await reopened.services.store.readEventReview(
          'discussion:$eventId',
          viewerId: 'u-me',
        ),
        isNull,
      );
    },
  );

  testWidgets(
    'late prior owner post receipt cannot paint or claim a success in replacement session',
    (t) async {
      final h = await fixture();
      final l = await english();
      final held = Completer<Object?>();
      h.backend.on('POST', discussion, (_) => held.future);
      await pumpScreen(t, h, thread());
      await t.pumpAndSettle();
      await write(t, 'Old discussion draft');
      for (var i = 0; i < 4; i++) {
        await t.pump();
      }
      expect(h.backend.calls('POST', discussion), hasLength(1));
      await replace(h);
      await t.pumpAndSettle();
      held.complete(
        FakeBackend.json(post(postId, 'Old discussion draft'), 201),
      );
      await t.pumpAndSettle();
      expect(find.text('Old discussion draft'), findsNothing);
      expect(find.text(l.eventDiscussionPosted), findsNothing);
      expect(
        await h.services.store.readEventReview(
          'discussion:$eventId',
          viewerId: 'replacement-discussion-owner',
        ),
        isNull,
      );
    },
  );

  testWidgets(
    'host unknown removal retains selected row until explicit current thread review',
    (t) async {
      final h = await fixture();
      final l = await english();
      h.backend
        ..on(
          'GET',
          discussion,
          (_) => page([post(postId, 'Other participant content', own: false)]),
        )
        ..on(
          'DELETE',
          '$discussion/$postId',
          (_) => http.Response('unexpected', 204),
        );
      await pumpScreen(t, h, thread(manager: true));
      await t.pumpAndSettle();
      final remove = find.widgetWithText(TextButton, l.actionRemove);
      await t.ensureVisible(remove);
      await t.tap(remove);
      await t.pumpAndSettle();
      await t.tap(
        find.descendant(
          of: find.byType(AlertDialog),
          matching: find.widgetWithText(TextButton, l.actionRemove),
        ),
      );
      await t.pumpAndSettle();
      expect(find.text('Other participant content'), findsOneWidget);
      expect(find.text(l.eventDiscussionRemovalUnconfirmed), findsOneWidget);
      expect(find.text(l.eventDiscussionRemoved), findsNothing);
      expect(h.backend.calls('DELETE', '$discussion/$postId'), hasLength(1));
      h.backend.on('GET', discussion, (_) => page([]));
      await t.tap(find.text(l.eventDiscussionRefreshCurrent));
      await t.pumpAndSettle();
      expect(find.text('Other participant content'), findsNothing);
      expect(h.backend.calls('DELETE', '$discussion/$postId'), hasLength(1));
    },
  );

  testWidgets(
    'empty signed discussion continuation is discoverable and raw cursor is forwarded',
    (t) async {
      final h = await fixture();
      final l = await english();
      h.backend.on(
        'GET',
        discussion,
        (r) => r.url.queryParameters['cursor'] == null
            ? page([], next: cursor)
            : page([
                post(postId, 'Continuation discussion fixture', own: false),
              ]),
      );
      await pumpScreen(t, h, thread());
      await t.pumpAndSettle();
      expect(find.text(l.eventDiscussionEmptyTitle), findsNothing);
      await t.tap(find.byKey(const Key('event-discussion-more')));
      await t.pumpAndSettle();
      expect(find.text('Continuation discussion fixture'), findsOneWidget);
      expect(
        h.backend.calls('GET', discussion).last.url.queryParameters['cursor'],
        cursor,
      );
    },
  );

  testWidgets('roster exact filter changes retire delayed earlier page', (
    t,
  ) async {
    final h = await fixture();
    final l = await english();
    final held = Completer<Object?>();
    h.backend.on(
      'GET',
      roster,
      (r) => r.url.queryParameters['status'] == null
          ? held.future
          : page([attendee(second, 'Current going attendee')]),
    );
    await pumpScreen(t, h, const EventAttendeesScreen(eventId: eventId));
    await t.pump();
    await t.tap(find.widgetWithText(ChoiceChip, l.eventsGoing));
    await t.pumpAndSettle();
    held.complete(
      page([attendee(postId, 'Old unfiltered attendee', status: 'NOT_GOING')]),
    );
    await t.pumpAndSettle();
    expect(find.text('Current going attendee'), findsOneWidget);
    expect(find.text('Old unfiltered attendee'), findsNothing);
  });

  testWidgets(
    'empty roster window has explicit continuation; repeated signed cursor remains retryable',
    (t) async {
      final h = await fixture();
      final l = await english();
      h.backend.on('GET', roster, (_) => page([], next: cursor));
      await pumpScreen(t, h, const EventAttendeesScreen(eventId: eventId));
      await t.pumpAndSettle();
      expect(find.text(l.eventAttendeesEmptyTitle), findsNothing);
      await t.tap(find.text(l.ownListLoadMore));
      await t.pumpAndSettle();
      expect(find.text(l.eventAttendeesEmptyTitle), findsNothing);
      h.backend.on('GET', roster, (r) {
        expect(r.url.queryParameters['cursor'], cursor);
        return page([attendee(second, 'Recovered attendee')]);
      });
      await t.tap(find.text(l.stateLoadMoreFailed));
      await t.pumpAndSettle();
      expect(find.text('Recovered attendee'), findsOneWidget);
    },
  );

  testWidgets(
    'old private attendee page retires on owner replacement even with same target',
    (t) async {
      final h = await fixture();
      h.backend.on(
        'GET',
        roster,
        (_) => page([attendee(postId, 'Prior private roster row')]),
      );
      await pumpScreen(t, h, const EventAttendeesScreen(eventId: eventId));
      await t.pumpAndSettle();
      expect(find.text('Prior private roster row'), findsOneWidget);
      h.backend.on(
        'GET',
        roster,
        (_) => http.Response('not current manager', 404),
      );
      await replace(h);
      await t.pumpAndSettle();
      expect(find.text('Prior private roster row'), findsNothing);
    },
  );
  testWidgets(
    'host exact empty204 confirms only the selected discussion removal',
    (t) async {
      final h = await fixture();
      final l = await english();
      final held = Completer<Object?>();
      h.backend
        ..on(
          'GET',
          discussion,
          (_) => page([
            post(postId, 'Selected removal fixture', own: false),
            post(second, 'Other retained fixture', own: false),
          ]),
        )
        ..on('DELETE', '$discussion/$postId', (_) => held.future);
      await pumpScreen(t, h, thread(manager: true));
      await t.pumpAndSettle();
      final remove = find.widgetWithText(TextButton, l.actionRemove).first;
      await t.ensureVisible(remove);
      await t.tap(remove);
      await t.pumpAndSettle();
      await t.tap(
        find.descendant(
          of: find.byType(AlertDialog),
          matching: find.widgetWithText(TextButton, l.actionRemove),
        ),
      );
      await t.pump();
      expect(find.text('Selected removal fixture'), findsOneWidget);
      held.complete(http.Response('', 204));
      await t.pumpAndSettle();
      expect(find.text('Selected removal fixture'), findsNothing);
      expect(find.text('Other retained fixture'), findsOneWidget);
      expect(h.backend.calls('DELETE', '$discussion/$postId'), hasLength(1));
    },
  );
  testWidgets(
    'same-owner event target reuse cannot append a delayed old roster page',
    (t) async {
      const target = '00000000-0000-4000-8000-000000000824';
      final h = await fixture();
      final held = Completer<Object?>();
      h.backend
        ..on('GET', roster, (_) => held.future)
        ..on(
          'GET',
          '/api/v1/events/$target/attendees',
          (_) => page([attendee(second, 'New target roster fixture')]),
        )
        ..on(
          'GET',
          '/api/v1/events/$target',
          (_) => {
            ...detail.event(target: target, manager: true),
            'hostId': 'u-me',
          },
        );
      final selected = ValueNotifier(eventId);
      addTearDown(selected.dispose);
      await pumpScreen(
        t,
        h,
        ValueListenableBuilder<String>(
          valueListenable: selected,
          builder: (context, value, _) => EventAttendeesScreen(eventId: value),
        ),
      );
      await t.pump();
      selected.value = target;
      await t.pumpAndSettle();
      held.complete(page([attendee(postId, 'Late old target attendee')]));
      await t.pumpAndSettle();
      expect(find.text('New target roster fixture'), findsOneWidget);
      expect(find.text('Late old target attendee'), findsNothing);
    },
  );
  testWidgets(
    'late old signed discussion page cannot enter replacement owner view',
    (t) async {
      final h = await fixture();
      final held = Completer<Object?>();
      h.backend.on(
        'GET',
        discussion,
        (r) => r.url.queryParameters['cursor'] == null
            ? page([
                post(postId, 'Current old discussion fixture', own: false),
              ], next: cursor)
            : held.future,
      );
      await pumpScreen(t, h, thread());
      await t.pumpAndSettle();
      final more = find.byKey(const Key('event-discussion-more'));
      await t.ensureVisible(more);
      await t.tap(more);
      await t.pump();
      await replace(h);
      await t.pumpAndSettle();
      held.complete(
        page([post(second, 'Delayed old discussion fixture', own: false)]),
      );
      await t.pumpAndSettle();
      expect(find.text('Current old discussion fixture'), findsNothing);
      expect(find.text('Delayed old discussion fixture'), findsNothing);
    },
  );
}
