import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/features/onboarding/onboarding_communities_step.dart';
import 'community_shell_report_receipt_test.dart'
    show id, path, shell, fixture, switchOwner;
import 'community_membership_receipt_scope_test.dart' show joined, requested;
import 'support/harness.dart';

const suggestions = '/api/v1/recommendations/communities',
    directory = '/api/v1/communities';
final join = '$path/join',
    accept = '/api/v1/recommendations/COMMUNITIES/$id/accept';
final button = find.byKey(ValueKey('onboarding-community-join-$id'));
final review = find.byKey(ValueKey('onboarding-community-review-$id'));
List<Object?> recommend() => [
  {
    'candidateId': id,
    'domain': 'COMMUNITIES',
    'score': 1.5,
    'reasonCode': 'FRIENDS_ARE_MEMBERS',
    'reasonDetail': 2,
  },
];
Map<String, Object?> pageEnvelope(List<Object?> rows, {String? cursor}) => {
  'items': rows,
  'nextCursor': cursor,
  'totalCount': null,
};

class Counter {
  int joined = 0, next = 0;
}

Future<TestHarness> onboardingFixture({Object? recommended}) async {
  final h = await fixture();
  h.backend.on('GET', suggestions, (_) => recommended ?? recommend());
  h.backend.on('GET', directory, (_) => pageEnvelope([shell()]));
  return h;
}

Widget step(Counter count, {bool active = true}) => Scaffold(
  body: OnboardingCommunitiesStep(
    active: active,
    scopeCurrent: () => true,
    onNext: () => count.next++,
    onJoined: () => count.joined++,
    skip: const Text('Skip fixture'),
  ),
);
Future<void> open(WidgetTester t, TestHarness h, Counter count) async {
  await pumpScreen(t, h, step(count));
  await t.pumpAndSettle();
}

Future<void> tapJoin(WidgetTester t, {bool settle = true}) async {
  await t.ensureVisible(button);
  await t.pumpAndSettle();
  await t.tap(button);
  if (settle) {
    await t.pumpAndSettle();
  } else {
    await t.pump();
    await t.pump(const Duration(milliseconds: 100));
  }
}

void main() {
  test(
    'exact recommendations and directory current native shapes, malformed not empty fallback',
    () async {
      final h = await onboardingFixture();
      final recommendations = await h.services.discovery.currentCommunities();
      expect(recommendations.single.domain, 'COMMUNITIES');
      expect(recommendations.single.candidateId, id);
      for (final invalid in [
        {'items': []},
        [
          {'candidateId': id, 'domain': 'PEOPLE', 'score': 1.0},
        ],
        [...recommend(), ...recommend()],
      ]) {
        h.backend.on('GET', suggestions, (_) => invalid);
        await expectLater(
          h.services.discovery.currentCommunities(),
          throwsA(isA<FormatException>()),
        );
      }
      final directoryReceipt = await h.services.communities.discoverExact();
      expect(directoryReceipt.items.single.id, id);
      for (final bad in [
        <Object>[],
        {'items': [], 'nextCursor': null},
        pageEnvelope([shell(visibility: 'PRIVATE', role: 'MEMBER')]),
        pageEnvelope([shell(), shell()]),
      ]) {
        h.backend.on('GET', directory, (_) => bad);
        await expectLater(
          h.services.communities.discoverExact(),
          throwsA(isA<FormatException>()),
        );
      }
    },
  );
  testWidgets(
    'community suggestions are not fetched until actual active onboarding step',
    (t) async {
      final h = await onboardingFixture();
      final count = Counter(), active = ValueNotifier(false);
      addTearDown(active.dispose);
      await pumpScreen(
        t,
        h,
        ValueListenableBuilder(
          valueListenable: active,
          builder: (context, value, _) => step(count, active: value),
        ),
      );
      await t.pumpAndSettle();
      expect(h.backend.calls('GET', suggestions), isEmpty);
      expect(h.backend.calls('GET', directory), isEmpty);
      active.value = true;
      await t.pumpAndSettle();
      expect(h.backend.calls('GET', suggestions), hasLength(1));
      expect(find.text('Synthetic community'), findsOneWidget);
    },
  );
  testWidgets(
    'exact recommended JOINED increments once and sends only actual current acceptance after receipt',
    (t) async {
      final h = await onboardingFixture();
      final count = Counter(),
          l = await english(),
          delayed = Completer<http.Response>();
      h.backend.on('POST', join, (_) => delayed.future);
      h.backend.on('POST', accept, (r) {
        expect(r.body, isEmpty);
        return http.Response('', 204);
      });
      await open(t, h, count);
      await tapJoin(t, settle: false);
      expect(count.joined, 0);
      expect(h.backend.calls('POST', accept), isEmpty);
      expect(
        find.byWidgetPredicate(
          (w) => w is Icon && w.semanticLabel == l.onboardingJoined,
        ),
        findsNothing,
      );
      delayed.complete(FakeBackend.json(joined()));
      await t.pumpAndSettle();
      expect(count.joined, 1);
      expect(h.backend.calls('POST', join), hasLength(1));
      expect(h.backend.calls('POST', accept), hasLength(1));
      expect(
        find.byWidgetPredicate(
          (w) => w is Icon && w.semanticLabel == l.onboardingJoined,
        ),
        findsOneWidget,
      );
      await t.tap(find.widgetWithText(FilledButton, l.actionNext));
      await t.pumpAndSettle();
      expect(count.next, 1);
    },
  );
  testWidgets(
    'exact REQUESTED permits next without joined count, joined check or recommendation acceptance',
    (t) async {
      final h = await onboardingFixture();
      final count = Counter(), l = await english();
      h.backend.on(
        'GET',
        path,
        (_) => shell(visibility: 'RESTRICTED', canRead: false),
      );
      h.backend.on('POST', join, (_) => requested());
      await open(t, h, count);
      expect(
        find.widgetWithText(OutlinedButton, l.communityDetailAskToJoin),
        findsOneWidget,
      );
      await tapJoin(t);
      expect(find.text(l.communitiesRequestPending), findsOneWidget);
      expect(
        find.byWidgetPredicate(
          (w) => w is Icon && w.semanticLabel == l.onboardingJoined,
        ),
        findsNothing,
      );
      expect(count.joined, 0);
      expect(h.backend.calls('POST', accept), isEmpty);
      expect(h.backend.calls('POST', join), hasLength(1));
      await t.tap(find.widgetWithText(FilledButton, l.actionNext));
      await t.pumpAndSettle();
      expect(count.next, 1);
    },
  );
  testWidgets(
    'verified empty recommendations allow exact directory fallback; no recommendation metric for fallback join',
    (t) async {
      final h = await onboardingFixture(recommended: <Object>[]);
      final count = Counter();
      h.backend.on('POST', join, (_) => joined());
      await open(t, h, count);
      expect(h.backend.calls('GET', directory), hasLength(1));
      await tapJoin(t);
      expect(count.joined, 1);
      expect(h.backend.calls('POST', accept), isEmpty);
    },
  );
  testWidgets(
    'unknown recommendations error is not empty or fallback; explicit retry only',
    (t) async {
      final h = await onboardingFixture();
      final count = Counter(), l = await english();
      h.backend.on('GET', suggestions, (_) => FakeBackend.json({}, 503));
      await open(t, h, count);
      expect(find.text(l.stateErrorTitle), findsOneWidget);
      expect(h.backend.calls('GET', directory), isEmpty);
      expect(find.text('Synthetic community'), findsNothing);
      h.backend.on('GET', suggestions, (_) => <Object>[]);
      await t.tap(find.text(l.actionRetry));
      await t.pumpAndSettle();
      expect(h.backend.calls('GET', directory), hasLength(1));
      expect(find.text('Synthetic community'), findsOneWidget);
      expect(count.joined, 0);
    },
  );
  testWidgets(
    'directory empty-with-cursor is honest current suggestion window, not complete absence',
    (t) async {
      final h = await onboardingFixture(recommended: <Object>[]);
      final count = Counter(), l = await english();
      h.backend.on('GET', directory, (_) => pageEnvelope([], cursor: 'opaque'));
      await open(t, h, count);
      expect(find.text(l.onboardingCommunityMoreMayExist), findsOneWidget);
      expect(find.text(l.onboardingCommunitiesEmpty), findsNothing);
      expect(h.backend.calls('POST', join), isEmpty);
    },
  );
  testWidgets(
    'unknown join receipt explicit read-only review; current membership not retroactively counted or accepted',
    (t) async {
      final h = await onboardingFixture();
      final count = Counter(), l = await english();
      h.backend.on('POST', join, (_) => joined(target: 'another'));
      await open(t, h, count);
      await tapJoin(t);
      expect(review, findsOneWidget);
      expect(count.joined, 0);
      expect(h.backend.calls('POST', accept), isEmpty);
      h.backend.on('GET', path, (_) => shell(role: 'MEMBER'));
      await t.tap(review);
      await t.pumpAndSettle();
      expect(
        find.byWidgetPredicate(
          (w) => w is Icon && w.semanticLabel == l.onboardingJoined,
        ),
        findsOneWidget,
      );
      expect(count.joined, 0);
      expect(h.backend.calls('POST', join), hasLength(1));
      expect(h.backend.calls('POST', accept), isEmpty);
    },
  );
  testWidgets(
    'preflight changed to pending current membership no mutation or joined metric',
    (t) async {
      final h = await onboardingFixture();
      final count = Counter(), l = await english();
      await open(t, h, count);
      h.backend.on(
        'GET',
        path,
        (_) => {...shell(), 'viewerRequestPending': true},
      );
      await tapJoin(t);
      expect(find.text(l.communitiesRequestPending), findsOneWidget);
      expect(h.backend.calls('POST', join), isEmpty);
      expect(count.joined, 0);
      expect(h.backend.calls('POST', accept), isEmpty);
    },
  );
  testWidgets(
    'recommendation acceptance failure cannot undo exact joined count or fabricate second write',
    (t) async {
      final h = await onboardingFixture();
      final count = Counter(), l = await english();
      h.backend.on('POST', join, (_) => joined());
      h.backend.on('POST', accept, (_) => FakeBackend.json({}, 503));
      await open(t, h, count);
      await tapJoin(t);
      expect(count.joined, 1);
      expect(
        find.byWidgetPredicate(
          (w) => w is Icon && w.semanticLabel == l.onboardingJoined,
        ),
        findsOneWidget,
      );
      expect(h.backend.calls('POST', join), hasLength(1));
      expect(h.backend.calls('POST', accept), hasLength(1));
    },
  );
  testWidgets(
    'old owner late recommendation hydration cannot show previous community or probe directory',
    (t) async {
      final h = await onboardingFixture();
      final count = Counter(), delayed = Completer<http.Response>();
      h.backend.on('GET', path, (_) => delayed.future);
      await pumpScreen(t, h, step(count));
      await t.pump();
      await t.pump(const Duration(milliseconds: 100));
      expect(h.backend.calls('GET', path), hasLength(1));
      await switchOwner(h);
      await t.pumpAndSettle();
      delayed.complete(FakeBackend.json(shell()));
      await t.pumpAndSettle();
      expect(find.text('Synthetic community'), findsNothing);
      expect(h.backend.calls('GET', directory), isEmpty);
      expect(h.backend.calls('POST', join), isEmpty);
    },
  );
  testWidgets(
    'old owner in-flight join late success never counts or sends replacement recommendation acceptance',
    (t) async {
      final h = await onboardingFixture();
      final count = Counter(), delayed = Completer<http.Response>();
      h.backend.on('POST', join, (_) => delayed.future);
      await open(t, h, count);
      await tapJoin(t, settle: false);
      expect(h.backend.calls('POST', join), hasLength(1));
      await switchOwner(h);
      await t.pumpAndSettle();
      delayed.complete(FakeBackend.json(joined()));
      await t.pumpAndSettle();
      expect(count.joined, 0);
      expect(find.text('Synthetic community'), findsNothing);
      expect(h.backend.calls('POST', accept), isEmpty);
    },
  );
  testWidgets(
    'leaving active onboarding step retires in-flight receipt and keeps next step unpolluted',
    (t) async {
      final h = await onboardingFixture();
      final count = Counter(),
          active = ValueNotifier(true),
          delayed = Completer<http.Response>();
      addTearDown(active.dispose);
      h.backend.on('POST', join, (_) => delayed.future);
      await pumpScreen(
        t,
        h,
        ValueListenableBuilder(
          valueListenable: active,
          builder: (context, value, _) => step(count, active: value),
        ),
      );
      await t.pumpAndSettle();
      await tapJoin(t, settle: false);
      active.value = false;
      await t.pumpAndSettle();
      delayed.complete(FakeBackend.json(joined()));
      await t.pumpAndSettle();
      expect(count.joined, 0);
      expect(h.backend.calls('POST', accept), isEmpty);
    },
  );
}
