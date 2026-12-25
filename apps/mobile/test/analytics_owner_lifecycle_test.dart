import 'dart:async';
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/models/settings.dart';
import 'package:nexora_mobile/src/services/analytics_service.dart';

import 'support/harness.dart';

const privacyRoute = '/api/v1/privacy/settings';
const ingest = '/api/v1/analytics/events';

Map<String, Object?> catalogue(bool granted, {bool minor = false}) => {
  'settings': [
    {
      'key': 'privacy.data.analytics_telemetry',
      'kind': 'BOOLEAN',
      'value': granted ? 'true' : 'false',
      'defaultValue': 'true',
      'explicit': true,
    },
  ],
  'minor': minor,
};
Map<String, Object?> receipt() => {
  'accepted': 1,
  'duplicates': 0,
  'dropped': <String, int>{},
  'rejected': <Object>[],
};

TestHarness fixture({
  bool granted = true,
  Map<String, String>? storage,
  bool signedIn = true,
}) {
  final h = TestHarness(storage: storage, signedIn: signedIn);
  h.backend
    ..on('GET', privacyRoute, (_) => catalogue(granted))
    ..on('POST', ingest, (_) => FakeBackend.json(receipt(), 202));
  return h;
}

Future<void> bind(TestHarness h) async {
  await h.boot();
  await h.services.analytics.refreshConsent();
}

Future<void> replace(
  TestHarness h, {
  bool grant = true,
  bool other = true,
}) async {
  if (other) {
    h.backend.on(
      'GET',
      '/api/v1/users/me',
      (_) => {...viewerProfile, 'userId': 'replacement-analytics-owner'},
    );
  }
  h.backend.on('GET', privacyRoute, (_) => catalogue(grant));
  await h.services.session.adoptSession(
    const TokenPair(
      accessToken: 'replacement-analytics-access',
      refreshToken: 'replacement-analytics-refresh',
    ),
  );
  await h.services.analytics.refreshConsent();
}

List<Map<String, dynamic>> events(TestHarness h) => [
  for (final request in h.backend.calls('POST', ingest))
    ...((jsonDecode(request.body) as Map<String, dynamic>)['events'] as List)
        .cast<Map<String, dynamic>>(),
];

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  test(
    'replacement actor does not inherit queued events or late previous consent',
    () async {
      final h = fixture();
      addTearDown(h.services.dispose);
      await bind(h);
      final analytics = h.services.analytics;
      expect(analytics.consent, AnalyticsConsent.granted);
      final oldAnon = analytics.anonymousId;
      analytics.record(
        'post_opened',
        properties: {'postId': 'synthetic-old-post'},
      );
      final held = Completer<Object?>();
      final started = Completer<void>();
      h.backend.on('GET', privacyRoute, (_) {
        started.complete();
        return held.future;
      });
      final oldRead = analytics.refreshConsent();
      await started.future;
      await replace(h, grant: false);
      held.complete(catalogue(true));
      await oldRead;
      expect(analytics.consent, AnalyticsConsent.denied);
      expect(analytics.anonymousId, isNot(oldAnon));
      expect(analytics.queued, isEmpty);
      analytics.record(
        'post_opened',
        properties: {'postId': 'synthetic-new-denied'},
      );
      await analytics.flush();
      expect(h.backend.calls('POST', ingest), isEmpty);
    },
  );

  test(
    'in-flight old batch cannot remove, replay or reattribute replacement owner events',
    () async {
      final h = fixture();
      addTearDown(h.services.dispose);
      await bind(h);
      final analytics = h.services.analytics;
      analytics.record('post_opened', properties: {'postId': 'synthetic-old'});
      final held = Completer<Object?>();
      final started = Completer<void>();
      h.backend.on('POST', ingest, (_) {
        started.complete();
        return held.future;
      });
      final oldFlush = analytics.flush();
      await started.future;
      expect(h.backend.calls('POST', ingest), hasLength(1));
      await replace(h);
      analytics.record('post_opened', properties: {'postId': 'synthetic-new'});
      h.backend.on('POST', ingest, (_) => FakeBackend.json(receipt(), 202));
      held.complete(FakeBackend.json(receipt(), 202));
      await oldFlush;
      expect(analytics.queued.single['properties'], {
        'postId': 'synthetic-new',
      });
      expect(h.backend.calls('POST', ingest), hasLength(1));
      await analytics.flush();
      final calls = h.backend.calls('POST', ingest);
      expect(calls.map((r) => r.headers['Authorization']), [
        'Bearer access',
        'Bearer replacement-analytics-access',
      ]);
      expect(events(h).map((e) => e['properties']), [
        {'postId': 'synthetic-old'},
        {'postId': 'synthetic-new'},
      ]);
      for (final event in events(h)) {
        expect(event.containsKey('owner'), isFalse);
        expect(event.containsKey('userId'), isFalse);
      }
      expect(analytics.queued, isEmpty);
    },
  );

  test(
    'same-owner persisted queue waits for current exact consent, then replays only its own prior event',
    () async {
      final first = fixture();
      await bind(first);
      first.services.analytics.record(
        'post_opened',
        properties: {'postId': 'same-owner-event'},
      );
      final oldAnon = first.services.analytics.anonymousId;
      first.services.dispose();
      await pumpEventQueue();
      final second = fixture(storage: first.storage);
      addTearDown(second.services.dispose);
      second.backend.on('GET', privacyRoute, (_) => FakeBackend.json({}, 503));
      await bind(second);
      final analytics = second.services.analytics;
      expect(analytics.anonymousId, oldAnon);
      expect(analytics.queued.single['properties'], {
        'postId': 'same-owner-event',
      });
      analytics.record(
        'post_opened',
        properties: {'postId': 'unconfirmed-new'},
      );
      await analytics.flush();
      expect(analytics.queued, hasLength(1));
      expect(second.backend.calls('POST', ingest), isEmpty);
      second.backend.on('GET', privacyRoute, (_) => catalogue(true));
      await analytics.refreshConsent();
      await analytics.flush();
      expect(events(second).single['properties'], {
        'postId': 'same-owner-event',
      });
    },
  );

  test(
    'old unbound v1 state cannot grant consent or upload events for current owner',
    () async {
      final h = fixture(
        granted: false,
        storage: {
          'nx_access_token': 'access',
          'nx_refresh_token': 'refresh',
          'nx_analytics_state': jsonEncode({
            'v': 1,
            'anonymousId': 'an_aaaaaaaaaaaaaaaaaaaaaaaa',
            'consent': 'granted',
            'minor': false,
            'queue': [
              {
                'event': {'name': 'post_opened'},
                'queuedAt': '2026-12-25T00:00:00Z',
              },
            ],
          }),
        },
      );
      addTearDown(h.services.dispose);
      await bind(h);
      expect(h.services.analytics.consent, AnalyticsConsent.denied);
      expect(
        h.services.analytics.anonymousId,
        isNot('an_aaaaaaaaaaaaaaaaaaaaaaaa'),
      );
      expect(h.services.analytics.queued, isEmpty);
      await h.services.analytics.flush();
      expect(h.backend.calls('POST', ingest), isEmpty);
    },
  );

  test(
    'a later valid privacy decision wins over earlier same-owner consent read',
    () async {
      final h = fixture();
      addTearDown(h.services.dispose);
      await bind(h);
      final analytics = h.services.analytics;
      analytics.record(
        'post_opened',
        properties: {'postId': 'synthetic-old-grant'},
      );
      final held = Completer<Object?>();
      final started = Completer<void>();
      h.backend.on('GET', privacyRoute, (_) {
        started.complete();
        return held.future;
      });
      final old = analytics.refreshConsent();
      await started.future;
      analytics.applyPrivacySettings(
        PrivacySettings.fromExactCatalogue(
          catalogue(false),
          contentType: 'application/json',
          hasContentRange: false,
        ),
      );
      held.complete(catalogue(true));
      await old;
      expect(analytics.consent, AnalyticsConsent.denied);
      expect(analytics.queued, isEmpty);
    },
  );

  test(
    'anonymous necessary events are sent anonymously and unsent ones do not become actor events',
    () async {
      final h = fixture(signedIn: false);
      addTearDown(h.services.dispose);
      await h.boot();
      final analytics = h.services.analytics;
      final anonymousId = analytics.anonymousId;
      analytics.record('app_opened');
      analytics.record('post_opened', properties: {'postId': 'not-allowed'});
      await analytics.flush();
      expect(events(h).single['name'], 'app_opened');
      expect(
        h.backend.calls('POST', ingest).single.headers['Authorization'],
        isNull,
      );
      analytics.record('registration_started', properties: {'method': 'email'});
      h.backend.on('GET', '/api/v1/users/me', (_) => viewerProfile);
      await h.services.session.adoptSession(
        const TokenPair(
          accessToken: 'fixture-new-actor',
          refreshToken: 'fixture-new-refresh',
        ),
      );
      await analytics.refreshConsent();
      expect(analytics.queued, isEmpty);
      expect(analytics.anonymousId, isNot(anonymousId));
      await analytics.flush();
      expect(h.backend.calls('POST', ingest), hasLength(1));
    },
  );

  test('unconfirmed ingest status cannot discard a same-owner event', () async {
    final h = fixture();
    addTearDown(h.services.dispose);
    await bind(h);
    final analytics = h.services.analytics;
    analytics.record('post_opened', properties: {'postId': 'synthetic-retry'});
    final id = analytics.queued.single['eventId'];
    h.backend.on('POST', ingest, (_) => receipt());
    await analytics.flush();
    expect(analytics.queued.single['eventId'], id);
    h.backend.on('POST', ingest, (_) => FakeBackend.json(receipt(), 202));
    await analytics.flush(force: true);
    expect(analytics.queued, isEmpty);
    expect(events(h).map((e) => e['eventId']), [id, id]);
  });
  test(
    'flush waiting on old session consent cannot dispatch replacement owner queue',
    () async {
      final h = fixture();
      addTearDown(h.services.dispose);
      await bind(h);
      final analytics = h.services.analytics;
      final held = Completer<Object?>();
      final started = Completer<void>();
      h.backend.on('GET', privacyRoute, (_) {
        started.complete();
        return held.future;
      });
      await h.services.session.adoptSession(
        const TokenPair(
          accessToken: 'same-owner-relock',
          refreshToken: 'same-owner-refresh',
        ),
      );
      await started.future;
      analytics.record('app_opened');
      final oldFlush = analytics.flush();
      await replace(h);
      analytics.record(
        'post_opened',
        properties: {'postId': 'replacement-only'},
      );
      held.complete(catalogue(true));
      await oldFlush;
      expect(h.backend.calls('POST', ingest), isEmpty);
      expect(analytics.queued.single['properties'], {
        'postId': 'replacement-only',
      });
      await analytics.flush();
      expect(events(h).single['properties'], {'postId': 'replacement-only'});
    },
  );
}
