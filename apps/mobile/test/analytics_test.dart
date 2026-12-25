import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/core/api_client.dart';
import 'package:nexora_mobile/src/core/connectivity.dart';
import 'package:nexora_mobile/src/core/local_store.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/services/analytics_service.dart';
import 'package:nexora_mobile/src/services/data_saver.dart';
import 'package:nexora_mobile/src/services/settings_controller.dart';
import 'package:nexora_mobile/src/widgets/impression_tracker.dart';

import 'support/fake_storage.dart';
import 'support/harness.dart';

/// The client analytics queue: consent gate, envelope, persistence and backoff (`docs/analytics/EVENT_SCHEMA.md`
/// §1, §4, §5), plus data saver's decision and the feed-impression visibility rule.
void main() {
  final uuid = RegExp(r'^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$');

  ({AnalyticsService analytics, FakeBackend backend, Map<String, String> stored,
    NetworkStatus network, Future<void> Function(bool, bool) signIn,
    Future<void> Function() bind, Future<void> Function() signOut})
      build({Map<String, String>? stored, DateTime Function()? clock}) {
    final data = stored ?? <String, String>{};
    final backend = FakeBackend(signedIn: false)
      ..on('POST', '/api/v1/analytics/events', (_) => FakeBackend.json(
        {'accepted': 1, 'duplicates': 0, 'dropped': {}, 'rejected': []}, 202));
    final network = NetworkStatus();
    final api = NexoraApiClient(tokenStore: TokenStore(inMemorySecureStorage({})), httpClient: backend.client);
    String? actor;
    final analytics = AnalyticsService(
      api: api, viewerId: () => actor,
      store: LocalStore(inMemorySecureStorage(data)),
      network: network,
      locale: () => 'hi-IN',
      timers: false,
      clock: clock,
    );
    Future<void> bind() async {
      await api.setTokens(const TokenPair(accessToken:'synthetic-analytics-access',refreshToken:'synthetic-analytics-refresh'));
      actor='synthetic-analytics-owner';
      await analytics.onSignedIn();
    }
    Future<void> signIn(bool granted, bool minor) async {
      backend.on('GET','/api/v1/privacy/settings',(_) => {
        'settings':[{'key':'privacy.data.analytics_telemetry','kind':'BOOLEAN','value':'$granted',
          'defaultValue':'true','explicit':true}],
        'minor':minor,
      });
      await bind();
    }
    Future<void> signOut() async {
      await api.clear();
      actor=null;
      analytics.onSignedOut();
    }
    return (analytics: analytics, backend: backend, stored: data, network: network,
      signIn:signIn,bind:bind,signOut:signOut);
  }

  List<Map<String, dynamic>> sent(FakeBackend backend) => [
        for (final request in backend.calls('POST', '/api/v1/analytics/events'))
          ...((jsonDecode(request.body) as Map<String, dynamic>)['events'] as List).cast<Map<String, dynamic>>(),
      ];

  test('optional reel watch gate requires current adult owner grant', () async {
    final t = build();
    await t.analytics.load();
    expect(t.analytics.mayCollectVideoTelemetry, isFalse);
    await t.signIn(true, false);
    expect(t.analytics.mayCollectVideoTelemetry, isTrue);
    await t.signOut();
    expect(t.analytics.mayCollectVideoTelemetry, isFalse);
    await t.signIn(true, true);
    expect(t.analytics.mayCollectVideoTelemetry, isFalse);
    await t.signOut();
    await t.signIn(false, false);
    expect(t.analytics.mayCollectVideoTelemetry, isFalse);
  });

  test('signed out, only strictly-necessary events are collected', () async {
    final t = build();
    await t.analytics.load();
    t.analytics.record('app_opened', properties: {'coldStart': true});
    t.analytics.record('registration_started', properties: {'method': 'email'});
    t.analytics.record('post_opened', properties: {'postId': 'p1'});
    t.analytics.record('feed_impression', properties: {'postIds': ['p1']});
    expect(t.analytics.queued.map((event) => event['name']), ['app_opened', 'registration_started']);
  });

  test('a denial sends nothing at all and empties what was queued', () async {
    final t = build();
    await t.analytics.load();
    t.analytics.record('app_opened');
    await t.signIn(false, false);
    expect(t.analytics.queued, isEmpty);
    t.analytics.record('login_completed', properties: {'mfaUsed': false});
    t.analytics.record('post_opened', properties: {'postId': 'p1'});
    await t.analytics.flush();
    expect(t.analytics.queued, isEmpty);
    expect(t.backend.calls('POST', '/api/v1/analytics/events'), isEmpty);
  });

  test('a grant collects consent-gated events, with the documented envelope only', () async {
    final t = build();
    await t.analytics.load();
    await t.signIn(true, false);
    t.analytics.record('post_opened', properties: {'postId': 'p1', 'source': null});
    await t.analytics.flush();

    final events = sent(t.backend);
    expect(events, hasLength(1));
    final event = events.single;
    expect(event.keys.toSet(),
        {'eventId', 'name', 'schemaVersion', 'occurredAt', 'anonymousId', 'sessionId', 'context', 'properties'});
    expect(event['eventId'], matches(uuid));
    expect(event['sessionId'], matches(uuid));
    expect(event['anonymousId'], matches(RegExp(r'^an_[0-9a-f]{24}$')));
    expect(event['schemaVersion'], 1);
    expect(DateTime.parse(event['occurredAt'] as String).isUtc, isTrue);
    // Null properties are omitted rather than sent as nulls.
    expect(event['properties'], {'postId': 'p1'});
    final context = event['context'] as Map<String, dynamic>;
    expect(
      context.keys.toSet().difference({'platform', 'appVersion', 'locale', 'networkType', 'isMetered', 'screen', 'consent'}),
      isEmpty,
    );
    expect(context['locale'], 'hi-IN');
    expect(context['consent'], {'analytics': true, 'version': 1});
    expect(t.analytics.queued, isEmpty);
  });

  test('names the server would refuse are never queued', () async {
    final t = build();
    await t.analytics.load();
    await t.signIn(true, false);
    t.analytics.record('post_shared_external');
    t.analytics.record('video_progress');
    expect(t.analytics.queued, isEmpty);
  });

  test('a consenting minor contributes only the §4.1 subset', () async {
    final t = build();
    await t.analytics.load();
    await t.signIn(true, true);
    t.analytics.record('onboarding_completed');
    t.analytics.record('post_opened', properties: {'postId': 'p1'});
    t.analytics.record('app_opened');
    expect(t.analytics.queued.map((event) => event['name']), ['onboarding_completed', 'app_opened']);
  });

  test('offline: kept and backed off, then discarded after five attempts', () async {
    var now = DateTime.utc(2026, 9, 28, 10);
    final t = build(clock: () => now);
    await t.analytics.load();
    t.analytics.record('app_opened');
    t.backend.offline = true;

    await t.analytics.flush();
    expect(t.analytics.queued, hasLength(1));
    final attempts = t.backend.requests.length;

    // Inside the backoff window nothing is attempted.
    await t.analytics.flush();
    expect(t.backend.requests.length, attempts);

    for (var i = 0; i < 4; i++) {
      now = now.add(const Duration(minutes: 10));
      await t.analytics.flush();
    }
    expect(t.analytics.queued, isEmpty);
    expect(t.analytics.droppedCount, 1);
  });

  test('same-owner queue survives restart; sign-out does not reattribute previous account events', () async {
    final first = build();
    await first.analytics.load();
    await first.signIn(true, false);
    first.analytics.record('app_opened');
    first.analytics.record('post_opened', properties: {'postId': 'p1'});
    first.analytics.dispose();
    await pumpEventQueue();

    final second = build(stored: first.stored);
    await second.analytics.load();
    // Persisted account events wait for the same owner to be validated.
    await second.analytics.flush();
    expect(sent(second.backend), isEmpty);
    await second.signIn(true,false);
    expect(second.analytics.queued.map((event) => event['name']), ['app_opened', 'post_opened']);
    expect(second.analytics.anonymousId, first.analytics.anonymousId);
    // A cold start is a new session.
    expect(second.analytics.sessionId, isNot(first.analytics.sessionId));

    final before = second.analytics.anonymousId;
    await second.signOut();
    expect(second.analytics.queued, isEmpty);
    expect(second.analytics.anonymousId, isNot(before));
    second.analytics.record('app_opened');
    expect(second.analytics.queued.map((event) => event['name']), ['app_opened']);
  });

  test('a signed-in account with no consent reading waits, and a failed read denies', () async {
    final t = build();
    await t.analytics.load();
    t.backend.on('GET', '/api/v1/privacy/settings', (_) => http.Response('{}', 503));
    await t.bind();
    expect(t.analytics.consent, AnalyticsConsent.denied);
    t.analytics.record('login_completed', properties: {'mfaUsed': false});
    expect(t.analytics.queued, isEmpty);
  });

  group('data saver', () {
    test('on mobile data by default, and follows the choice', () async {
      final settings = SettingsController(LocalStore(inMemorySecureStorage({})));
      await settings.load();
      final network = NetworkStatus();
      final saver = DataSaver(settings: settings, network: network);
      addTearDown(saver.dispose);

      expect(settings.dataSaver, DataSaverMode.cellular);
      expect(saver.active, isFalse);
      network.reportKind(NetworkKind.cellular);
      expect(saver.active, isTrue);
      await settings.setDataSaver(DataSaverMode.off);
      expect(saver.active, isFalse);
      network.reportKind(NetworkKind.wifi);
      await settings.setDataSaver(DataSaverMode.always);
      expect(saver.active, isTrue);
    });
  });

  testWidgets('feed impressions: half visible for a second, counted once', (tester) async {
    final t = build();
    await t.analytics.load();
    await t.signIn(true, false);
    var clock = Duration.zero;
    final batcher = FeedImpressionBatcher(
      analytics: t.analytics,
      feedKind: () => 'HOME',
      rankerVersion: () => 3,
      now: () => clock,
    );
    final controller = ScrollController();
    addTearDown(controller.dispose);

    await tester.pumpWidget(MaterialApp(
      home: ListView.builder(
        controller: controller,
        itemCount: 30,
        itemBuilder: (context, index) => ViewportImpression(
          batcher: batcher,
          postId: 'p$index',
          position: index,
          mediaVisible: false,
          child: SizedBox(height: 300, child: Text('post $index')),
        ),
      ),
    ));
    await tester.pump();

    // Scrolled past quickly: under a second on screen is not an impression.
    clock += const Duration(milliseconds: 400);
    controller.jumpTo(900);
    await tester.pump();
    expect(t.analytics.queued, isEmpty);

    // Read for two seconds, then scrolled away.
    clock += const Duration(seconds: 2);
    controller.jumpTo(3000);
    await tester.pump();
    final impressions = t.analytics.queued.where((event) => event['name'] == 'post_impression').toList();
    expect(impressions, isNotEmpty);
    final first = impressions.first['properties'] as Map<String, Object?>;
    expect(first['feedKind'], 'HOME');
    expect(first['dwellMs'], 2000);
    expect(impressions.map((event) => (event['properties'] as Map)['postId']).toSet().length, impressions.length);

    batcher.flush();
    final batch = t.analytics.queued.lastWhere((event) => event['name'] == 'feed_impression');
    final properties = batch['properties'] as Map<String, Object?>;
    expect(properties['rankerVersion'], 3);
    expect((properties['postIds'] as List).length, impressions.length);
  });
}
