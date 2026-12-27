import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/features/stories/story_viewer_screen.dart';
import 'package:nexora_mobile/src/models/story.dart';
import 'package:nexora_mobile/src/models/settings.dart';
import 'package:nexora_mobile/src/services/settings_controller.dart';
import 'package:nexora_mobile/src/widgets/video_view.dart';

import 'story_report_scope_test.dart' as fixtures;
import 'support/harness.dart';

const one = fixtures.first, two = fixtures.second, author = fixtures.author;
const view = '${fixtures.endpoint}/views',
    otherView = '${fixtures.otherEndpoint}/views';
const detail = fixtures.endpoint;
const authorEndpoint = '/api/v1/stories/users/$author';

Map<String, Object?> consent() => {
  'minor': false,
  'settings': [
    {
      'key': 'privacy.data.analytics_telemetry',
      'kind': 'BOOLEAN',
      'value': 'true',
      'defaultValue': 'true',
      'explicit': true,
    },
  ],
};
TestHarness fixture({Map<String, Object?>? row}) {
  final h = fixtures.fixture(row: row);
  h.backend
    ..on('GET', '/api/v1/privacy/settings', (_) => consent())
    ..on('POST', view, (_) => http.Response('', 204))
    ..on('POST', otherView, (_) => http.Response('', 204));
  return h;
}

Iterable<Map<String, Object?>> viewed(TestHarness h) => h
    .services
    .analytics
    .queued
    .where((event) => event['name'] == 'story_viewed');
Iterable<Map<String, Object?>> completed(TestHarness h) => h
    .services
    .analytics
    .queued
    .where((event) => event['name'] == 'story_completed');

Future<void> open(
  WidgetTester t,
  TestHarness h, {
  Widget? child,
  bool dataSaver = false,
}) async {
  await h.boot();
  await h.services.analytics.refreshConsent();
  if (dataSaver) await h.services.settings.setDataSaver(DataSaverMode.always);
  await pumpScreen(t, h, child ?? const StoryViewerScreen.single(storyId: one));
  await t.pump(const Duration(milliseconds: 100));
  await t.pump(const Duration(milliseconds: 100));
}

void main() {
  test(
    'exact functional view204 current nonowner live only; no generic200/null body or auth retry',
    () async {
      final h = fixture();
      await h.boot();
      final s = h.services.stories, live = Story.fromJson(fixtures.story());
      expect(await s.markViewedExact(live, 'u-me'), isTrue);
      expect(jsonDecode(h.backend.calls('POST', view).single.body), {
        'completed': false,
      });
      h.backend.on('POST', view, (_) => FakeBackend.json(null, 204));
      expect(await s.markViewedExact(live, 'u-me'), isFalse);
      h.backend.on('POST', view, (_) => FakeBackend.json({}, 200));
      expect(await s.markViewedExact(live, 'u-me'), isFalse);
      h.backend.on(
        'POST',
        view,
        (_) => FakeBackend.json({
          'error': {'code': 'UNAUTHORIZED'},
        }, 401),
      );
      expect(await s.markViewedExact(live, 'u-me'), isFalse);
      expect(h.backend.calls('POST', '/api/v1/auth/refresh'), isEmpty);
      final count = h.backend.calls('POST', view).length;
      expect(await s.markViewedExact(live, 'other-owner'), isFalse);
      expect(
        await s.markViewedExact(
          Story.fromJson(fixtures.story(writer: 'u-me')),
          'u-me',
        ),
        isFalse,
      );
      expect(
        await s.markViewedExact(
          Story.fromJson(fixtures.story(expires: '2026-12-02T00:00:00Z')),
          'u-me',
        ),
        isFalse,
      );
      expect(h.backend.calls('POST', view), hasLength(count));
    },
  );

  testWidgets(
    'foreground rendered text marks exact once and current consent event only after receipt',
    (t) async {
      final h = fixture(), held = Completer<Object?>();
      h.backend.on('POST', view, (_) => held.future);
      await open(t, h);
      expect(find.text('Visible synthetic story'), findsOneWidget);
      expect(h.backend.calls('POST', view), hasLength(1));
      expect(viewed(h), isEmpty);
      held.complete(http.Response('', 204));
      await t.pump(const Duration(milliseconds: 50));
      expect(viewed(h), hasLength(1));
      expect((viewed(h).single['properties'] as Map), {
        'storyId': one,
        'authorId': author,
        'position': 0,
      });
      await t.pump(const Duration(seconds: 2));
      expect(h.backend.calls('POST', view), hasLength(1));
      expect(completed(h), isEmpty);
    },
  );

  for (final row in [
    fixtures.story(writer: 'u-me'),
    fixtures.story(expires: '2026-12-02T00:00:00Z'),
    fixtures.story(archived: '2026-12-02T00:00:00Z'),
    {...fixtures.story(), 'kind': 'PHOTO', 'textBody': null, 'media': null},
    {...fixtures.story(), 'textBody': ''},
  ]) {
    testWidgets(
      'own/expired/archive/unrendered story never marks view ${row['authorId']}/${row['kind']}/${row['expiresAt']}/${row['archivedAt']}/${row['textBody']}',
      (t) async {
        final h = fixture(row: row);
        await open(t, h);
        expect(h.backend.calls('POST', view), isEmpty);
        expect(viewed(h), isEmpty);
        expect(completed(h), isEmpty);
      },
    );
  }

  testWidgets('data saver untapped video poster is not playback or a view', (
    t,
  ) async {
    final h = fixture(
      row: {
        ...fixtures.story(),
        'kind': 'VIDEO',
        'textBody': null,
        'media': {
          'id': '44444444-4444-4444-8444-444444444444',
          'kind': 'VIDEO',
          'status': 'READY',
          'renditions': [
            {
              'variant': 'HLS',
              'url': 'https://media.example.invalid/synthetic.m3u8',
              'expiresAt': '2099-01-01T00:00:00Z',
              'contentType': 'application/vnd.apple.mpegurl',
            },
          ],
          'durationMs': 3000,
        },
      },
    );
    await open(t, h, dataSaver: true);
    expect(find.byType(AssetVideoPlayer), findsOneWidget);
    await t.pump(const Duration(seconds: 8));
    expect(h.backend.calls('POST', view), isEmpty);
    expect(viewed(h), isEmpty);
    expect(completed(h), isEmpty);
  });

  testWidgets(
    'background pauses actual text clock, no next frame view until visible resume',
    (t) async {
      final h = fixture();
      h.backend.on(
        'GET',
        authorEndpoint,
        (_) => [
          fixtures.story(),
          fixtures.story(id: two, text: 'Current second story'),
        ],
      );
      await open(t, h, child: const StoryViewerScreen(userId: author));
      expect(h.backend.calls('POST', view), hasLength(1));
      t.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
      t.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
      t.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
      void resume() {
        if (t.binding.lifecycleState == AppLifecycleState.paused) {
          t.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
        }
        if (t.binding.lifecycleState == AppLifecycleState.hidden) {
          t.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
        }
        if (t.binding.lifecycleState == AppLifecycleState.inactive) {
          t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
        }
      }

      addTearDown(resume);
      await t.pump(const Duration(seconds: 15));
      expect(h.backend.calls('POST', otherView), isEmpty);
      expect(completed(h), isEmpty);
      expect(h.backend.calls('POST', view), hasLength(1));
      resume();
      await t.pump(const Duration(milliseconds: 100));
      await t.pump(const Duration(seconds: 5));
      await t.pump(const Duration(milliseconds: 100));
      expect(h.backend.calls('POST', otherView), hasLength(1));
      expect(h.backend.calls('POST', view).map((r) => jsonDecode(r.body)), [
        {'completed': false},
        {'completed': true},
      ]);
      expect(completed(h), hasLength(1));
      expect((completed(h).single['properties'] as Map)['storyId'], one);
      expect((completed(h).single['properties'] as Map)['watchedMs'], 5000);
    },
  );

  testWidgets(
    'malformed view receipt no analytics, no automatic replay on same first frame',
    (t) async {
      final h = fixture();
      h.backend.on('POST', view, (_) => FakeBackend.json(null, 204));
      await open(t, h);
      expect(h.backend.calls('POST', view), hasLength(1));
      expect(viewed(h), isEmpty);
      await t.tapAt(const Offset(15, 300));
      await t.pump(const Duration(milliseconds: 100));
      expect(h.backend.calls('POST', view), hasLength(1));
      expect(viewed(h), isEmpty);
    },
  );

  testWidgets(
    'late exact old-epoch view receipt does not record story analytics or reveal old content',
    (t) async {
      final h = fixture(), held = Completer<Object?>(), l = await english();
      h.backend.on('POST', view, (_) => held.future);
      await open(t, h);
      expect(h.backend.calls('POST', view), hasLength(1));
      expect(viewed(h), isEmpty);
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
          (_) => {'accessToken': 'same-new', 'refreshToken': 'same-refresh'},
        );
      await h.services.api.get(count);
      held.complete(http.Response('', 204));
      await t.pumpAndSettle();
      expect(find.text(l.storyUnavailableTitle), findsOneWidget);
      expect(viewed(h), isEmpty);
      expect(h.backend.calls('POST', view), hasLength(1));
    },
  );
  testWidgets(
    'early explicit swipe marks only actual visible initial view, never full completion',
    (t) async {
      final h = fixture();
      h.backend.on(
        'GET',
        authorEndpoint,
        (_) => [
          fixtures.story(),
          fixtures.story(id: two, text: 'Current second story'),
        ],
      );
      await open(t, h, child: const StoryViewerScreen(userId: author));
      expect(h.backend.calls('POST', view), hasLength(1));
      await t.tapAt(const Offset(350, 300));
      await t.pump(const Duration(milliseconds: 100));
      await t.pump(const Duration(milliseconds: 100));
      expect(h.backend.calls('POST', otherView), hasLength(1));
      expect(h.backend.calls('POST', view).map((r) => jsonDecode(r.body)), [
        {'completed': false},
      ]);
      expect(completed(h), isEmpty);
    },
  );

  testWidgets(
    'unconfirmed completed-view receipt is not acknowledged or automatically replayed',
    (t) async {
      final h = fixture();
      h.backend
        ..on(
          'GET',
          authorEndpoint,
          (_) => [
            fixtures.story(),
            fixtures.story(id: two, text: 'Current second story'),
          ],
        )
        ..on(
          'POST',
          view,
          (r) => jsonDecode(r.body)['completed'] == true
              ? http.Response('{}', 503)
              : http.Response('', 204),
        );
      await open(t, h, child: const StoryViewerScreen(userId: author));
      await t.pump(const Duration(seconds: 5));
      await t.pump(const Duration(milliseconds: 120));
      expect(h.backend.calls('POST', view).map((r) => jsonDecode(r.body)), [
        {'completed': false},
        {'completed': true},
      ]);
      expect(completed(h), isEmpty);
      await t.tapAt(const Offset(10, 300));
      await t.pump(const Duration(milliseconds: 100));
      await t.pump(const Duration(seconds: 5));
      await t.pump(const Duration(milliseconds: 100));
      expect(h.backend.calls('POST', view), hasLength(2));
      expect(completed(h), isEmpty);
    },
  );

  testWidgets(
    'consent change cannot recollect earlier visible completion; functional exact upgrade still honest',
    (t) async {
      final h = fixture();
      h.backend.on(
        'GET',
        authorEndpoint,
        (_) => [
          fixtures.story(),
          fixtures.story(id: two, text: 'Current second story'),
        ],
      );
      await open(t, h, child: const StoryViewerScreen(userId: author));
      h.services.analytics.applyPrivacySettings(
        PrivacySettings.fromJson({
          'minor': false,
          'settings': [
            {
              'key': 'privacy.data.analytics_telemetry',
              'kind': 'BOOLEAN',
              'value': 'false',
              'defaultValue': 'false',
              'explicit': true,
            },
          ],
        }),
      );
      h.services.analytics.applyPrivacySettings(
        PrivacySettings.fromJson(consent()),
      );
      await t.pump(const Duration(seconds: 5));
      await t.pump(const Duration(milliseconds: 100));
      expect(h.backend.calls('POST', view).map((r) => jsonDecode(r.body)), [
        {'completed': false},
        {'completed': true},
      ]);
      expect(completed(h), isEmpty);
    },
  );
  testWidgets(
    'late exact completed receipt from retired epoch never enters analytics',
    (t) async {
      final h = fixture(), held = Completer<Object?>(), l = await english();
      h.backend
        ..on(
          'GET',
          authorEndpoint,
          (_) => [
            fixtures.story(),
            fixtures.story(id: two, text: 'Current second story'),
          ],
        )
        ..on(
          'POST',
          view,
          (r) => jsonDecode(r.body)['completed'] == true
              ? held.future
              : http.Response('', 204),
        );
      await open(t, h, child: const StoryViewerScreen(userId: author));
      await t.pump(const Duration(seconds: 5));
      await t.pump(const Duration(milliseconds: 100));
      expect(h.backend.calls('POST', view).map((r) => jsonDecode(r.body)), [
        {'completed': false},
        {'completed': true},
      ]);
      expect(completed(h), isEmpty);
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
          (_) => {'accessToken': 'same-new', 'refreshToken': 'same-refresh'},
        );
      await h.services.api.get(count);
      held.complete(http.Response('', 204));
      await t.pumpAndSettle();
      expect(find.text(l.storyUnavailableTitle), findsOneWidget);
      expect(completed(h), isEmpty);
      expect(h.backend.calls('POST', view), hasLength(2));
    },
  );
}
