import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/profile/people_list_screen.dart';

import 'support/harness.dart';

const target = '20000000-0000-4000-8000-000000000001';
const other = '20000000-0000-4000-8000-000000000002';
const one = '10000000-0000-4000-8000-000000000002';
const two = '10000000-0000-4000-8000-000000000001';
const path = '/api/v1/graph/followers/$target';
const summaryPath = '/api/v1/users/summaries';
const at = '2026-03-01T11:31:00.123456789Z';
Map<String, Object?> edge(String id, String name, {String since = at}) => {
  'userId': id,
  'handle': 'person',
  'displayName': name,
  'since': since,
};
Map<String, Object?> summary(String id, String name) => {
  'userId': id,
  'handle': 'person',
  'displayName': name,
  'verified': false,
};

void main() {
  testWidgets(
    'omitted summaries never fall back to edge identities and raw nanosecond cursor continues',
    (t) async {
      final h = TestHarness();
      h.backend
        ..on(
          'GET',
          path,
          (r) => switch (r.url.queryParameters['beforeId']) {
            null => [edge(one, 'Withheld edge name')],
            one => [edge(two, 'Different edge name')],
            _ => <Object>[],
          },
        )
        ..on(
          'GET',
          summaryPath,
          (r) => r.url.queryParametersAll['ids']!.contains(two)
              ? [summary(two, 'Authorized summary')]
              : <Object>[],
        );
      await h.boot();
      final l = await english();
      await pumpScreen(
        t,
        h,
        const PeopleListScreen(handle: target, kind: PeopleListKind.followers),
      );
      await t.pumpAndSettle();
      expect(find.text('Withheld edge name'), findsNothing);
      expect(find.text(l.peopleListEmptyTitle), findsNothing);
      await t.tap(find.text(l.ownListLoadMore));
      await t.pumpAndSettle();
      expect(find.text('Authorized summary'), findsOneWidget);
      expect(find.text('Different edge name'), findsNothing);
      final calls = h.backend.calls('GET', path);
      expect(calls[1].url.queryParameters['before'], at);
      expect(calls[1].url.queryParameters['beforeId'], one);
    },
  );

  testWidgets(
    'old owner late target resolution cannot dispatch graph or hydrate replacement',
    (t) async {
      final h = TestHarness(), held = Completer<Object?>();
      h.backend
        ..on('GET', '/api/v1/users/priya', (_) => held.future)
        ..on('GET', path, (_) => [edge(one, 'Old owner edge')])
        ..on('GET', summaryPath, (_) => [summary(one, 'Old owner summary')]);
      await h.boot();
      await pumpScreen(
        t,
        h,
        const PeopleListScreen(handle: 'priya', kind: PeopleListKind.followers),
      );
      await t.pump(const Duration(milliseconds: 200));
      expect(h.backend.calls('GET', '/api/v1/users/priya'), hasLength(1));
      h.backend
        ..on(
          'GET',
          '/api/v1/users/me',
          (_) => {...viewerProfile, 'userId': 'replacement'},
        )
        ..on(
          'GET',
          '/api/v1/users/priya',
          (_) => {'userId': other, 'handle': 'priya', 'isSelf': false},
        )
        ..on('GET', '/api/v1/graph/followers/$other', (_) => <Object>[]);
      await h.services.session.adoptSession(
        const TokenPair(
          accessToken: 'replacement',
          refreshToken: 'replacement-refresh',
        ),
      );
      held.complete({'userId': target, 'handle': 'priya', 'isSelf': false});
      await t.pumpAndSettle();
      expect(h.backend.calls('GET', path), isEmpty);
      expect(h.backend.calls('GET', summaryPath), isEmpty);
      expect(find.text('Old owner summary'), findsNothing);
    },
  );

  testWidgets(
    'route reuse retires visible old graph and delayed hydrate despite same widget state',
    (t) async {
      final h = TestHarness(), held = Completer<Object?>();
      h.backend
        ..on('GET', path, (_) => [edge(one, 'Old row')])
        ..on(
          'GET',
          '/api/v1/graph/friends/$other',
          (_) => [
            {'userId': two, 'since': at},
          ],
        )
        ..on(
          'GET',
          summaryPath,
          (r) => r.url.queryParametersAll['ids']!.contains(one)
              ? held.future
              : [summary(two, 'Current friend')],
        );
      await h.boot();
      late StateSetter change;
      var key = target, kind = PeopleListKind.followers;
      await pumpScreen(
        t,
        h,
        StatefulBuilder(
          builder: (ctx, setState) {
            change = setState;
            return PeopleListScreen(handle: key, kind: kind);
          },
        ),
      );
      await t.pump(const Duration(milliseconds: 200));
      change(() {
        key = other;
        kind = PeopleListKind.friends;
      });
      held.complete([summary(one, 'Old row')]);
      await t.pumpAndSettle();
      expect(find.text('Old row'), findsNothing);
      expect(find.text('Current friend'), findsOneWidget);
    },
  );

  test(
    'exact native service refuses malformed graph rows and foreign summary identities',
    () async {
      final h = TestHarness();
      await h.boot();
      h.backend.on(
        'GET',
        path,
        (_) => [edge(one, 'One'), edge(one, 'Duplicate')],
      );
      await expectLater(
        h.services.social.graphRowsExact(target, kind: 'followers'),
        throwsFormatException,
      );
      h.backend.on(
        'GET',
        path,
        (_) => [edge(one, 'One', since: '2026-02-31T11:31:00Z')],
      );
      await expectLater(
        h.services.social.graphRowsExact(target, kind: 'followers'),
        throwsFormatException,
      );
      h.backend.on('GET', summaryPath, (_) => [summary(two, 'Foreign')]);
      await expectLater(
        h.services.profiles.graphSummariesExact(
          h.services.session.profileCacheOwner!,
          {one},
        ),
        throwsFormatException,
      );
    },
  );
}
