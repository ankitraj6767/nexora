import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/features/stories/story_viewer_screen.dart';
import 'package:nexora_mobile/src/models/story.dart';

import 'reel_report_alias_test.dart' as reports;
import 'story_owner_scope_test.dart' as owner;
import 'support/harness.dart';

const first = '11111111-1111-4111-8111-111111111111';
const second = '22222222-2222-4222-8222-222222222222';
const author = '33333333-3333-4333-8333-333333333333';
const endpoint = '/api/v1/stories/$first',
    otherEndpoint = '/api/v1/stories/$second';
const reportKey = ValueKey('story-report-$first');
const otherReportKey = ValueKey('story-report-$second');

Map<String, Object?> story({
  String id = first,
  String writer = author,
  String text = 'Visible synthetic story',
  String created = '2026-12-01T00:00:00Z',
  String expires = '2099-01-01T00:00:00Z',
  String? archived,
}) => {
  'id': id,
  'authorId': writer,
  'authorDisplayName': 'Visible synthetic author',
  'kind': 'TEXT',
  'textBody': text,
  'createdAt': created,
  'expiresAt': expires,
  'archivedAt': archived,
  'viewerHasViewed': false,
  'reactionCount': 0,
  'audience': 'FOLLOWERS',
  'stickers': <Object>[],
};
TestHarness fixture({Map<String, Object?>? row}) {
  final h = TestHarness();
  h.backend
    ..on('GET', endpoint, (_) => row ?? story())
    ..on(
      'GET',
      otherEndpoint,
      (_) => story(id: second, text: 'Current second story'),
    )
    ..on(
      'GET',
      '/api/v1/stories/users/$author',
      (_) => [story(), story(id: second, text: 'Current second story')],
    )
    ..on('POST', '$endpoint/views', (_) => http.Response('', 204))
    ..on('POST', '$otherEndpoint/views', (_) => http.Response('', 204))
    ..on(
      'GET',
      reports.reasons,
      (_) => [
        {'reason': 'SPAM', 'isCatchAll': false},
      ],
    )
    ..on(
      'POST',
      reports.reports,
      (_) => FakeBackend.json(reports.receipt, 201),
    );
  return h;
}

Future<void> open(WidgetTester t, TestHarness h, {Widget? screen}) async {
  await owner.openStory(
    t,
    h,
    screen ?? const StoryViewerScreen.single(storyId: first),
  );
}

Future<void> report(WidgetTester t) async {
  await t.tap(find.byKey(reportKey));
  await t.pumpAndSettle();
}

Future<void> choose(WidgetTester t) async {
  await t.tap(find.text('Spam'));
  await t.pump();
}

Future<void> close(WidgetTester t) async {
  final back = find.byTooltip('Back');
  if (back.evaluate().isNotEmpty) {
    await t.tap(back.first);
    await t.pump(const Duration(milliseconds: 350));
  } else {
    final navigator = t.state<NavigatorState>(find.byType(Navigator).first);
    navigator.pop();
    await t.pump(const Duration(milliseconds: 350));
  }
}

void main() {
  test(
    'strict fresh same current live story identity; wrong owner/id/time/kind unavailable',
    () async {
      final h = fixture();
      await h.boot();
      final service = h.services.stories, selected = Story.fromJson(story());
      expect(await service.verifyStoryReportIdentity(selected, 'u-me'), isTrue);
      for (final invalid in [
        story(id: second),
        story(writer: second),
        story(expires: '2099-02-31T00:00:00Z'),
        story(expires: '2098-01-01T00:00:00Z'),
        story(archived: '2026-12-02T00:00:00Z'),
        {...story(), 'kind': 'VIDEO'},
      ]) {
        h.backend.on('GET', endpoint, (_) => invalid);
        expect(
          await service.verifyStoryReportIdentity(selected, 'u-me'),
          isFalse,
        );
      }
      expect(
        await service.verifyStoryReportIdentity(selected, 'replacement'),
        isFalse,
      );
    },
  );

  testWidgets(
    'visible current non-own live story exact double preflight and canonical STORY201 only',
    (t) async {
      final h = fixture(), l = await english();
      h.backend.on('POST', reports.reports, (r) {
        expect(jsonDecode(r.body), {
          'targetType': 'STORY',
          'targetId': first,
          'reason': 'SPAM',
          'sourceSurface': 'STORIES',
        });
        return FakeBackend.json(reports.receipt, 201);
      });
      await open(t, h);
      expect(find.byKey(reportKey), findsOneWidget);
      await report(t);
      expect(h.backend.calls('GET', endpoint), hasLength(2));
      await choose(t);
      await t.tap(find.text(l.reportSheetSubmit));
      await t.pump(const Duration(milliseconds: 350));
      await t.pump(const Duration(milliseconds: 100));
      expect(h.backend.calls('GET', endpoint), hasLength(3));
      expect(h.backend.calls('POST', reports.reports), hasLength(1));
      expect(h.backend.calls('POST', '/api/v1/graph/blocks/*'), isEmpty);
      expect(find.text(l.reportSubmitted), findsOneWidget);
    },
  );

  testWidgets(
    'fresh unavailable/mismatched story never opens report reasons or dispatch',
    (t) async {
      final h = fixture(), l = await english();
      await open(t, h);
      h.backend.on('GET', endpoint, (_) => story(writer: second));
      await t.tap(find.byKey(reportKey));
      await t.pump(const Duration(milliseconds: 350));
      expect(find.text(l.storyUnavailableBody), findsOneWidget);
      expect(h.backend.calls('GET', reports.reasons), isEmpty);
      expect(h.backend.calls('POST', reports.reports), isEmpty);
    },
  );

  for (final row in [
    story(writer: 'u-me'),
    story(expires: '2026-12-02T00:00:00Z'),
    story(archived: '2026-12-02T00:00:00Z'),
    {...story(), 'expiresAt': null},
  ]) {
    testWidgets(
      'not reportable own/expired/archived/unknown selected story ${row['authorId']}/${row['expiresAt']}/${row['archivedAt']}',
      (t) async {
        final h = fixture(row: row);
        await open(t, h);
        expect(find.byKey(reportKey), findsNothing);
        expect(h.backend.calls('GET', reports.reasons), isEmpty);
        expect(h.backend.calls('POST', reports.reports), isEmpty);
      },
    );
  }

  testWidgets(
    'target loses live visibility after sheet open; submit fresh preflight withholds report',
    (t) async {
      final h = fixture(), l = await english();
      await open(t, h);
      await report(t);
      await choose(t);
      h.backend.on(
        'GET',
        endpoint,
        (_) => FakeBackend.json({
          'error': {'code': 'STORY_EXPIRED'},
        }, 410),
      );
      await t.tap(find.text(l.reportSheetSubmit));
      await t.pumpAndSettle();
      expect(h.backend.calls('GET', endpoint), hasLength(3));
      expect(h.backend.calls('POST', reports.reports), isEmpty);
      expect(find.text(l.reportSheetSubmit), findsNothing);
      expect(find.text(l.reportSubmitted), findsNothing);
      await close(t);
    },
  );

  testWidgets(
    'credential epoch retires open old report and private story, no report dispatch',
    (t) async {
      final h = fixture(), l = await english();
      await open(t, h);
      await report(t);
      await choose(t);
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
      await t.pumpAndSettle();
      expect(find.text(l.reportSheetSubmit), findsNothing);
      expect(find.text('Visible synthetic story'), findsNothing);
      expect(h.backend.calls('POST', reports.reports), isEmpty);
      await close(t);
    },
  );

  testWidgets(
    'old owner replacement retires open report after reason selection',
    (t) async {
      final h = fixture(), l = await english();
      await open(t, h);
      await report(t);
      await choose(t);
      await reports.replace(h);
      await t.pumpAndSettle();
      expect(find.text(l.reportSheetSubmit), findsNothing);
      expect(find.text('Visible synthetic story'), findsNothing);
      expect(h.backend.calls('POST', reports.reports), isEmpty);
      await close(t);
    },
  );

  testWidgets(
    'route reused while fresh report target pending; no old report sheet or stale frame',
    (t) async {
      final h = fixture(), held = Completer<Object?>();
      var current = first;
      late StateSetter update;
      await open(
        t,
        h,
        screen: StatefulBuilder(
          builder: (_, set) {
            update = set;
            return StoryViewerScreen.single(storyId: current);
          },
        ),
      );
      h.backend.on('GET', endpoint, (_) => held.future);
      await t.tap(find.byKey(reportKey));
      await t.pump(const Duration(milliseconds: 50));
      expect(h.backend.calls('GET', endpoint), hasLength(2));
      update(() => current = second);
      await t.pump(const Duration(milliseconds: 100));
      held.complete(story());
      await t.pump(const Duration(milliseconds: 100));
      expect(find.text('Current second story'), findsOneWidget);
      expect(find.text('Visible synthetic story'), findsNothing);
      expect(find.byKey(otherReportKey), findsOneWidget);
      expect(h.backend.calls('GET', reports.reasons), isEmpty);
      expect(h.backend.calls('POST', reports.reports), isEmpty);
    },
  );

  testWidgets('expiry while sheet open retires form without late report', (
    t,
  ) async {
    final now = DateTime.now().toUtc();
    final row = story(
      created: now.subtract(const Duration(hours: 1)).toIso8601String(),
      expires: now.add(const Duration(seconds: 3)).toIso8601String(),
    );
    final h = fixture(row: row), l = await english();
    await open(t, h);
    await report(t);
    await choose(t);
    await t.pump(const Duration(seconds: 4));
    await t.pumpAndSettle();
    expect(find.text(l.reportSheetSubmit), findsNothing);
    expect(h.backend.calls('POST', reports.reports), isEmpty);
    await close(t);
  });
}
