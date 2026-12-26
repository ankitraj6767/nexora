import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/events/event_create_screen.dart';
import 'package:nexora_mobile/src/features/home/home_shell.dart';
import 'package:nexora_mobile/src/models/event.dart';

import 'support/harness.dart';

const id = '00000000-0000-4000-8000-000000000811';
const community = '00000000-0000-4000-8000-000000000812';
const path = '/api/v1/events';
const localKey = 'nx_event_attempt_reviews';
const title = 'Synthetic event draft';
const originalLink = 'https://meeting.example.invalid/private-fixture';

Map<String, Object?> view(
  Map<String, dynamic> payload, {
  String target = id,
  String owner = 'u-me',
}) => {
  ...payload,
  'id': target,
  'hostId': owner,
  'state': 'SCHEDULED',
  'canManage': true,
  'viewerInvited': false,
  'viewerRsvp': null,
  'cohostIds': <String>[],
  'goingCount': 0,
  'interestedCount': 0,
};
Map<String, Object?> baseline() => view({
  'title': 'Server original event',
  'description': 'Original details',
  'startsAt': DateTime.now()
      .toUtc()
      .add(const Duration(days: 2))
      .toIso8601String(),
  'endsAt': null,
  'timezone': '+00:00',
  'online': true,
  'onlineUrl': originalLink,
  'locationName': null,
  'visibility': 'PUBLIC',
  'communityId': null,
});
Map<String, Object?> payload() => {
  'title': title,
  'description': 'Details',
  'startsAt': DateTime.utc(2027, 1, 1).toIso8601String(),
  'endsAt': null,
  'timezone': '+00:00',
  'online': false,
  'onlineUrl': null,
  'locationName': 'Fixture location',
  'visibility': 'PUBLIC',
  'communityId': null,
};

Future<TestHarness> fixture({Map<String, String>? storage}) async {
  final h = TestHarness(storage: storage);
  h.backend.on('GET', '$path/$id', (_) => baseline());
  await h.boot();
  return h;
}

Future<void> typeTitle(WidgetTester t, String text) async {
  await t.enterText(find.byType(TextFormField).first, text);
  await t.pump();
}

Future<void> replace(TestHarness h) async {
  h.backend.on(
    'GET',
    '/api/v1/users/me',
    (_) => {...viewerProfile, 'userId': 'new-fixture-owner'},
  );
  await h.services.session.adoptSession(
    const TokenPair(
      accessToken: 'replacement-event-token',
      refreshToken: 'replacement-refresh',
    ),
  );
}

Map<String, dynamic> marker(TestHarness h, String key) =>
    ((jsonDecode(h.storage[localKey]!) as Map)['data'] as Map)[key]
        as Map<String, dynamic>;

void main() {
  test(
    'immutable event create201 and patch200 require actual target, owner, context, desired fields',
    () async {
      final h = await fixture();
      final service = h.services.events;
      final request = payload();
      h.backend.on(
        'POST',
        path,
        (_) => FakeBackend.json(view(Map<String, dynamic>.from(request)), 201),
      );
      expect((await service.create(request, owner: 'u-me')).id, id);
      for (final raw in [
        FakeBackend.json(view(Map<String, dynamic>.from(request)), 200),
        FakeBackend.json(
          view(Map<String, dynamic>.from(request), owner: 'wrong-owner'),
          201,
        ),
        FakeBackend.json({
          ...view(Map<String, dynamic>.from(request)),
          'title': 'Wrong title',
        }, 201),
        FakeBackend.json({
          ...view(Map<String, dynamic>.from(request)),
          'communityId': community,
        }, 201),
      ]) {
        h.backend.on('POST', path, (_) => raw);
        await expectLater(
          service.create(request, owner: 'u-me'),
          throwsA(anything),
        );
      }
      final before = h.backend.calls('POST', path).length;
      await expectLater(
        service.create({
          ...request,
          'online': true,
          'onlineUrl': 'javascript:alert(1)',
        }, owner: 'u-me'),
        throwsA(anything),
      );
      expect(h.backend.calls('POST', path), hasLength(before));
      final base = Event.fromJson(baseline());
      h.backend.on(
        'PATCH',
        '$path/$id',
        (_) => {...baseline(), 'title': 'Requested update'},
      );
      final updated = await service.update(base, {'title': 'Requested update'});
      expect(updated.title, 'Requested update');
      h.backend.on('PATCH', '$path/$id', (_) => baseline());
      await expectLater(
        service.update(base, {'title': 'Requested update'}),
        throwsA(anything),
      );
    },
  );

  test(
    'encrypted event markers are owner/context scoped, immutable and exact local attempt removal',
    () async {
      final h = await fixture();
      final store = h.services.store, generation = store.privatePageGeneration;
      const a = 'create:personal', b = 'edit:$id';
      expect(
        await store.reserveEventReview(
          a,
          'attempt-a',
          payload(),
          viewerId: 'u-me',
          generation: generation,
        ),
        isTrue,
      );
      expect(
        await store.reserveEventReview(
          a,
          'attempt-b',
          {'title': 'Cannot overwrite'},
          viewerId: 'u-me',
          generation: generation,
        ),
        isFalse,
      );
      expect(await store.readEventReview(a, viewerId: 'other-owner'), isNull);
      expect(await store.readEventReview(b, viewerId: 'u-me'), isNull);
      expect(
        await store.clearEventReview(
          a,
          'wrong-token',
          viewerId: 'u-me',
          generation: generation,
        ),
        isFalse,
      );
      expect(
        (await store.readEventReview(a, viewerId: 'u-me'))?['payload'],
        payload(),
      );
      expect(
        await store.clearEventReview(
          a,
          'attempt-a',
          viewerId: 'u-me',
          generation: generation,
        ),
        isTrue,
      );
      expect(await store.readEventReview(a, viewerId: 'u-me'), isNull);
    },
  );

  testWidgets(
    'current exact create stores immutable body before dispatch and only exact201 navigates',
    (t) async {
      final h = await fixture();
      final l = await english();
      h.backend.on('POST', path, (request) {
        final body = jsonDecode(request.body) as Map<String, dynamic>;
        expect(marker(h, 'create:personal')['payload'], body);
        expect(body['title'], title);
        expect(request.headers.containsKey('Idempotency-Key'), isFalse);
        return FakeBackend.json(view(body), 201);
      });
      await pumpScreen(t, h, const EventCreateScreen());
      await t.pumpAndSettle();
      await typeTitle(t, title);
      await t.tap(find.widgetWithText(FilledButton, l.communityCreateSubmit));
      await t.pumpAndSettle();
      expect(find.text('route:/e/$id'), findsOneWidget);
      expect(h.backend.calls('POST', path), hasLength(1));
      expect(
        await h.services.store.readEventReview(
          'create:personal',
          viewerId: 'u-me',
        ),
        isNull,
      );
    },
  );

  testWidgets(
    'ambiguous attempted create survives reopen read-only, explicit local discard never sends',
    (t) async {
      final h = await fixture();
      final l = await english();
      h.backend.on('POST', path, (request) {
        expect(
          marker(h, 'create:personal')['payload'],
          jsonDecode(request.body),
        );
        return http.Response('synthetic unavailable', 503);
      });
      await pumpScreen(t, h, const EventCreateScreen());
      await t.pumpAndSettle();
      await typeTitle(t, title);
      await t.tap(find.widgetWithText(FilledButton, l.communityCreateSubmit));
      await t.pumpAndSettle();
      expect(find.text(l.eventEditorReviewRequired), findsOneWidget);
      expect(
        t
            .widget<FilledButton>(
              find.widgetWithText(FilledButton, l.communityCreateSubmit),
            )
            .onPressed,
        isNull,
      );
      expect(h.backend.calls('POST', path), hasLength(1));
      final restarted = await fixture(storage: h.storage);
      await pumpScreen(t, restarted, const EventCreateScreen());
      await t.pumpAndSettle();
      expect(find.text(l.eventEditorReviewRequired), findsOneWidget);
      expect(
        t
            .widget<TextFormField>(find.byType(TextFormField).first)
            .controller!
            .text,
        title,
      );
      expect(restarted.backend.calls('POST', path), isEmpty);
      await t.tap(find.widgetWithText(TextButton, l.eventEditorDiscardReview));
      await t.pumpAndSettle();
      await t.tap(
        find.descendant(
          of: find.byType(AlertDialog),
          matching: find.widgetWithText(TextButton, l.eventEditorDiscardReview),
        ),
      );
      await t.pumpAndSettle();
      expect(find.text(l.eventEditorReviewRequired), findsNothing);
      expect(
        t
            .widget<TextFormField>(find.byType(TextFormField).first)
            .controller!
            .text,
        isEmpty,
      );
      expect(restarted.backend.calls('POST', path), isEmpty);
      expect(
        await restarted.services.store.readEventReview(
          'create:personal',
          viewerId: 'u-me',
        ),
        isNull,
      );
    },
  );

  testWidgets(
    'unsafe and blank online joining links cannot reserve or send an event',
    (t) async {
      final h = await fixture();
      final l = await english();
      await pumpScreen(t, h, const EventCreateScreen());
      await t.pumpAndSettle();
      await typeTitle(t, title);
      await t.tap(find.widgetWithText(SwitchListTile, l.eventCreateOnline));
      await t.pumpAndSettle();
      for (final invalid in [
        '',
        'javascript:alert(1)',
        'https://someone@meeting.example.invalid',
      ]) {
        await t.enterText(find.byType(TextFormField).at(1), invalid);
        await t.pump();
        await t.tap(find.widgetWithText(FilledButton, l.communityCreateSubmit));
        await t.pumpAndSettle();
        expect(find.text(l.eventCreateLinkInvalid), findsOneWidget);
        expect(h.backend.calls('POST', path), isEmpty);
        expect(h.storage[localKey], isNull);
      }
    },
  );

  testWidgets(
    'late exact create receipt is retired after owner replacement without navigation',
    (t) async {
      final h = await fixture();
      final l = await english();
      final held = Completer<Object?>();
      Map<String, dynamic>? submitted;
      h.backend.on('POST', path, (request) {
        submitted = jsonDecode(request.body) as Map<String, dynamic>;
        return held.future;
      });
      await pumpScreen(t, h, const EventCreateScreen());
      await t.pumpAndSettle();
      await typeTitle(t, title);
      await t.tap(find.widgetWithText(FilledButton, l.communityCreateSubmit));
      await t.pump();
      for (var i = 0; i < 4; i++) {
        await t.pump();
      }
      expect(submitted, isNotNull);
      await replace(h);
      await t.pumpAndSettle();
      held.complete(FakeBackend.json(view(submitted!), 201));
      await t.pumpAndSettle();
      expect(find.text(title), findsNothing);
      expect(find.text(l.eventDetailUnavailableTitle), findsOneWidget);
      expect(find.text('route:/e/$id'), findsNothing);
      expect(h.backend.calls('POST', path), hasLength(1));
      expect(
        await h.services.store.readEventReview(
          'create:personal',
          viewerId: 'new-fixture-owner',
        ),
        isNull,
      );
    },
  );

  testWidgets(
    'edit form only paints fresh current manager path; unauthorized link and stale route never shown',
    (t) async {
      final h = await fixture();
      h.backend.on(
        'GET',
        '$path/$id',
        (_) => {
          ...baseline(),
          'canManage': false,
          'viewerRsvp': 'INTERESTED',
          'onlineUrl': null,
        },
      );
      await pumpScreen(t, h, const EventEditLoader(eventId: id));
      await t.pumpAndSettle();
      expect(find.byType(TextFormField), findsNothing);
      expect(find.text(originalLink), findsNothing);
      expect(h.backend.calls('PATCH', '$path/$id'), isEmpty);
    },
  );

  testWidgets(
    'community create loads real authorized name and refuses stale nonmember context',
    (t) async {
      final h = await fixture();
      final l = await english();
      h.backend.on(
        'GET',
        '/api/v1/communities/$community',
        (_) => {
          'id': community,
          'name': 'Actual current group',
          'canRead': true,
          'viewerBanned': false,
          'viewerRole': 'MEMBER',
        },
      );
      await pumpScreen(t, h, const EventCreateScreen(communityId: community));
      await t.pumpAndSettle();
      await t.ensureVisible(
        find.text(l.eventCreateInNamedCommunity('Actual current group')),
      );
      expect(
        find.text(l.eventCreateInNamedCommunity('Actual current group')),
        findsOneWidget,
      );
      final other = await fixture();
      other.backend.on(
        'GET',
        '/api/v1/communities/$community',
        (_) => {
          'id': community,
          'name': 'Old private group',
          'canRead': false,
          'viewerBanned': true,
          'viewerRole': null,
        },
      );
      await pumpScreen(
        t,
        other,
        const EventCreateScreen(communityId: community),
      );
      await t.pumpAndSettle();
      expect(find.byType(TextFormField), findsNothing);
      expect(find.text('Old private group'), findsNothing);
      expect(other.backend.calls('POST', path), isEmpty);
    },
  );

  testWidgets(
    'same owner credential refresh retains ordinary draft only after exact unchanged manager read',
    (t) async {
      final h = await fixture();
      final l = await english();
      final original = baseline();
      h.backend.on('GET', '$path/$id', (_) => original);
      await pumpScreen(t, h, const EventEditLoader(eventId: id));
      await t.pumpAndSettle();
      await typeTitle(t, 'Current unsent edit fixture');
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
            'accessToken': 'new-same-owner',
            'refreshToken': 'new-refresh',
          },
        );
      await h.services.api.get(count);
      await t.pumpAndSettle();
      expect(
        t
            .widget<TextFormField>(find.byType(TextFormField).first)
            .controller!
            .text,
        'Current unsent edit fixture',
      );
      expect(
        t
            .widget<FilledButton>(
              find.widgetWithText(FilledButton, l.eventEditSave),
            )
            .onPressed,
        isNotNull,
      );
      reads = 0;
      h.backend.on(
        'GET',
        '$path/$id',
        (_) => {...original, 'title': 'Changed on server'},
      );
      await h.services.api.get(count);
      await t.pumpAndSettle();
      expect(find.text(l.eventEditorChanged), findsOneWidget);
      expect(
        t
            .widget<FilledButton>(
              find.widgetWithText(FilledButton, l.eventEditSave),
            )
            .onPressed,
        isNull,
      );
      expect(h.backend.calls('PATCH', '$path/$id'), isEmpty);
    },
  );

  testWidgets(
    'exact edit persists only changed fields, never prior private joining link',
    (t) async {
      final h = TestHarness();
      final l = await english();
      var current = baseline();
      h.backend
        ..on(
          'GET',
          '/api/v1/feed',
          (_) => {'items': <Object>[], 'nextCursor': null},
        )
        ..on('GET', '$path/$id', (_) => current)
        ..on(
          'GET',
          '$path/$id/attendees',
          (_) => {'items': <Object>[], 'nextCursor': null},
        )
        ..on(
          'GET',
          '$path/$id/discussion',
          (_) => {'items': <Object>[], 'nextCursor': null},
        );
      h.backend.on('PATCH', '$path/$id', (request) {
        final changes = jsonDecode(request.body) as Map<String, dynamic>;
        expect(changes, {'title': 'Requested edit'});
        expect(marker(h, 'edit:$id')['payload'], changes);
        expect(
          jsonEncode(marker(h, 'edit:$id')),
          isNot(contains(originalLink)),
        );
        current = {...current, ...changes};
        return current;
      });
      await bootApp(t, h);
      await t.pumpAndSettle();
      final router = GoRouter.of(t.element(find.byType(HomeShell)));
      unawaited(router.push('/e/$id/edit'));
      await t.pumpAndSettle();
      await typeTitle(t, 'Requested edit');
      await t.tap(find.widgetWithText(FilledButton, l.eventEditSave));
      await t.pumpAndSettle();
      expect(h.backend.calls('PATCH', '$path/$id'), hasLength(1));
      expect(
        await h.services.store.readEventReview('edit:$id', viewerId: 'u-me'),
        isNull,
      );
    },
  );
}
