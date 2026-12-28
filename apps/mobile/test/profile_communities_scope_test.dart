import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/features/profile/profile_communities_tab.dart';
import 'package:nexora_mobile/src/models/profile.dart';

import 'community_browse_scope_test.dart' show page, publicRow, privateRow;
import 'support/harness.dart';

const own = '/api/v1/communities/joined-by/u-me',
    other = '/api/v1/communities/joined-by/u-other';

Profile subject(String id) => Profile.fromJson({
  'userId': id,
  'handle': 'sample',
  'displayName': 'Sample',
  'isSelf': id == 'u-me',
});

void main() {
  testWidgets(
    'own profile lists current membership and follows empty continuation',
    (t) async {
      final h = TestHarness();
      h.backend.on(
        'GET',
        own,
        (r) => r.url.queryParameters['cursor'] == null
            ? page(next: 'opaque')
            : page(items: [privateRow()]),
      );
      await h.boot();
      final l = await english();
      await pumpScreen(
        t,
        h,
        Scaffold(body: ProfileCommunitiesTab(profile: subject('u-me'))),
      );
      await t.pumpAndSettle();
      expect(find.text(l.profileCommunitiesEmptyTitle), findsNothing);
      await t.tap(find.text(l.ownListLoadMore));
      await t.pumpAndSettle();
      expect(find.text('Synthetic joined'), findsOneWidget);
      expect(
        h.backend.calls('GET', own).last.url.queryParameters['cursor'],
        'opaque',
      );
    },
  );

  testWidgets(
    'current unavailable response is not empty, explicit retry reads current list',
    (t) async {
      final h = TestHarness();
      h.backend.on(
        'GET',
        other,
        (_) => FakeBackend.json({
          'error': {
            'code': 'DEPENDENCY_UNAVAILABLE',
            'message': 'Unavailable communities',
          },
        }, 503),
      );
      await h.boot();
      final l = await english();
      await pumpScreen(
        t,
        h,
        Scaffold(body: ProfileCommunitiesTab(profile: subject('u-other'))),
      );
      await t.pumpAndSettle();
      expect(find.text('Unavailable communities'), findsOneWidget);
      expect(find.text(l.profileCommunitiesEmptyTitle), findsNothing);
      h.backend.on('GET', other, (_) => page(items: [publicRow()]));
      await t.tap(find.text(l.actionRetry));
      await t.pumpAndSettle();
      expect(find.text('Synthetic discover'), findsOneWidget);
    },
  );

  testWidgets('reused tab shows only newly selected current profile', (
    t,
  ) async {
    final h = TestHarness(), held = Completer<Object?>();
    h.backend
      ..on('GET', other, (_) => held.future)
      ..on('GET', own, (_) => page(items: [privateRow()]));
    await h.boot();
    final chosen = ValueNotifier('u-other');
    addTearDown(chosen.dispose);
    await pumpScreen(
      t,
      h,
      Scaffold(
        body: ValueListenableBuilder(
          valueListenable: chosen,
          builder: (_, String value, _) =>
              ProfileCommunitiesTab(profile: subject(value)),
        ),
      ),
    );
    await t.pump();
    chosen.value = 'u-me';
    await t.pumpAndSettle();
    expect(find.text('Synthetic joined'), findsOneWidget);
    held.complete(page(items: [publicRow()]));
    await t.pumpAndSettle();
    expect(find.text('Synthetic discover'), findsNothing);
    expect(find.text('Synthetic joined'), findsOneWidget);
  });

  testWidgets('withheld current list displays private rather than empty', (
    t,
  ) async {
    final h = TestHarness();
    h.backend.on(
      'GET',
      other,
      (_) => FakeBackend.json({
        'error': {
          'code': 'COMMUNITIES_LIST_PRIVATE',
          'message': 'Private list',
        },
      }, 403),
    );
    await h.boot();
    final l = await english();
    await pumpScreen(
      t,
      h,
      Scaffold(body: ProfileCommunitiesTab(profile: subject('u-other'))),
    );
    await t.pumpAndSettle();
    expect(find.text(l.profileCommunitiesWithheldTitle), findsOneWidget);
    expect(find.text(l.profileCommunitiesEmptyTitle), findsNothing);
  });
}
