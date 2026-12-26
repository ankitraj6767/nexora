import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/discover/discover_screen.dart';

import 'support/harness.dart';

const candidate = '00000000-0000-4000-8000-000000000701';
const other = '00000000-0000-4000-8000-000000000702';
const people = '/api/v1/recommendations/people';
const dismiss = '/api/v1/recommendations/PEOPLE/$candidate/dismiss';
const accept = '/api/v1/recommendations/PEOPLE/$candidate/accept';

Map<String, Object?> suggestion(String id) => {
  'domain': 'PEOPLE',
  'candidateId': id,
  'score': 0.2,
  'reasonCode': 'NEW_TO_NEXORA',
  'reasonDetail': null,
};
Map<String, Object?> profile(String id) => {
  'userId': id,
  'handle': 'fixture-${id.substring(id.length - 2)}',
  'displayName': id == candidate
      ? 'Selected fixture person'
      : 'Another fixture person',
};

Future<TestHarness> fixture() async {
  final h = TestHarness();
  h.backend
    ..on('GET', people, (_) => [suggestion(candidate), suggestion(other)])
    ..on(
      'GET',
      '/api/v1/users/summaries',
      (_) => [profile(candidate), profile(other)],
    )
    ..on('GET', '/api/v1/recommendations/communities', (_) => <Object>[])
    ..on(
      'GET',
      '/api/v1/communities',
      (_) => {'items': <Object>[], 'nextCursor': null},
    )
    ..on('GET', '/api/v1/search/trending', (_) => {'terms': <Object>[]})
    ..on(
      'GET',
      '/api/v1/feed/discover',
      (_) => {'kind': 'DISCOVER', 'items': <Object>[], 'nextCursor': null},
    )
    ..on('POST', dismiss, (_) => http.Response('', 204));
  await h.boot();
  return h;
}

Finder selectedDismiss(String tooltip) => find.descendant(
  of: find.byKey(const ValueKey(candidate)),
  matching: find.byWidgetPredicate(
    (widget) => widget is IconButton && widget.tooltip == tooltip,
  ),
);

void main() {
  test(
    'exact current people body and one selected empty204; invalid IDs or domain never dispatch',
    () async {
      final h = await fixture();
      final service = h.services.discovery;
      expect((await service.currentPeople()).map((r) => r.candidateId), [
        candidate,
        other,
      ]);
      for (final v in [
        {
          'items': [suggestion(candidate)],
        },
        [
          {'candidateId': candidate, 'domain': 'CREATORS', 'score': 0.1},
        ],
        [suggestion(candidate), suggestion(candidate)],
        [suggestion('invalid')],
      ]) {
        h.backend.on('GET', people, (_) => v);
        await expectLater(service.currentPeople(), throwsA(anything));
      }
      await expectLater(
        service.dismissRecommendation(domain: 'OTHER', candidateId: candidate),
        throwsA(anything),
      );
      await expectLater(
        service.dismissRecommendation(domain: 'PEOPLE', candidateId: 'invalid'),
        throwsA(anything),
      );
      expect(
        h.backend.calls('POST', '/api/v1/recommendations/*/*/dismiss'),
        isEmpty,
      );
      await service.dismissRecommendation(
        domain: 'PEOPLE',
        candidateId: candidate,
      );
      expect(h.backend.calls('POST', dismiss), hasLength(1));
      h.backend.on('POST', accept, (_) => http.Response('', 204));
      await service.acceptRecommendation(
        domain: 'PEOPLE',
        candidateId: candidate,
      );
      expect(h.backend.calls('POST', accept), hasLength(1));
    },
  );

  testWidgets(
    'selected card remains while pending, exact204 removes only that card',
    (t) async {
      final h = await fixture();
      final l = await english();
      final held = Completer<Object?>();
      h.backend.on('POST', dismiss, (_) => held.future);
      await pumpScreen(t, h, const DiscoverScreen());
      await t.pumpAndSettle();
      expect(find.text('Selected fixture person'), findsOneWidget);
      final button = selectedDismiss(l.discoverNotInterested);
      await t.tap(button);
      await t.pump();
      expect(find.text('Selected fixture person'), findsOneWidget);
      expect(t.widget<IconButton>(button).onPressed, isNull);
      held.complete(http.Response('', 204));
      await t.pumpAndSettle();
      expect(find.text('Selected fixture person'), findsNothing);
      expect(find.text('Another fixture person'), findsOneWidget);
      expect(h.backend.calls('POST', dismiss), hasLength(1));
    },
  );

  for (final response in [
    http.Response('{}', 200),
    http.Response('unexpected', 204),
    http.Response('error', 503),
  ]) {
    testWidgets(
      'nonexact ${response.statusCode} retains candidate, explicit refresh only no dismissal replay',
      (t) async {
        final h = await fixture();
        final l = await english();
        h.backend.on('POST', dismiss, (_) => response);
        await pumpScreen(t, h, const DiscoverScreen());
        await t.pumpAndSettle();
        await t.tap(selectedDismiss(l.discoverNotInterested));
        await t.pumpAndSettle();
        expect(find.text('Selected fixture person'), findsOneWidget);
        expect(find.text(l.discoverDismissUnconfirmed), findsOneWidget);
        expect(
          t
              .widget<IconButton>(selectedDismiss(l.discoverNotInterested))
              .onPressed,
          isNull,
        );
        expect(h.backend.calls('GET', people), hasLength(1));
        h.backend.on('GET', people, (_) => [suggestion(other)]);
        await t.tap(find.text(l.discoverRefreshSuggestions));
        await t.pumpAndSettle();
        expect(find.text('Selected fixture person'), findsNothing);
        expect(find.text('Another fixture person'), findsOneWidget);
        expect(h.backend.calls('POST', dismiss), hasLength(1));
        expect(h.backend.calls('GET', people), hasLength(2));
      },
    );
  }

  testWidgets(
    'late previous owner receipt never removes replacement owner current same candidate',
    (t) async {
      final h = await fixture();
      final l = await english();
      final held = Completer<Object?>();
      h.backend.on('POST', dismiss, (_) => held.future);
      await pumpScreen(t, h, const DiscoverScreen());
      await t.pumpAndSettle();
      await t.tap(selectedDismiss(l.discoverNotInterested));
      await t.pump();
      h.backend.on(
        'GET',
        '/api/v1/users/me',
        (_) => {...viewerProfile, 'userId': 'replacement-owner'},
      );
      await h.services.session.adoptSession(
        const TokenPair(
          accessToken: 'replacement',
          refreshToken: 'new-refresh',
        ),
      );
      await t.pumpAndSettle();
      expect(find.text('Selected fixture person'), findsOneWidget);
      held.complete(http.Response('', 204));
      await t.pumpAndSettle();
      expect(find.text('Selected fixture person'), findsOneWidget);
      expect(find.text(l.discoverDismissUnconfirmed), findsNothing);
      expect(h.backend.calls('POST', dismiss), hasLength(1));
    },
  );
}
