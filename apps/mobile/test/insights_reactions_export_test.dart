import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/home/post_card.dart';
import 'package:nexora_mobile/src/features/settings/account_data_screen.dart';
import 'package:nexora_mobile/src/models/post.dart';
import 'package:nexora_mobile/src/models/settings.dart';
import 'package:nexora_mobile/src/widgets/reactions_sheet.dart';

import 'support/harness.dart';

Post _post({required bool isOwn}) => Post.fromJson({
      'id': 'p1',
      'authorId': isOwn ? 'u-me' : 'u-priya',
      'authorHandle': isOwn ? 'ankit' : 'priya',
      'authorDisplayName': isOwn ? 'Ankit Raj' : 'Priya',
      'body': 'Original text',
      'audience': 'PUBLIC',
      'createdAt': DateTime.now().toUtc().toIso8601String(),
      'isOwn': isOwn,
      'canReply': true,
    });

Future<TestHarness> _ready() async {
  final harness = TestHarness();
  await harness.boot();
  return harness;
}

Map<String, Object?> _actor(String id, String type) =>
    {'userId': id, 'reactionType': type, 'reactedAt': '2026-01-01T00:00:00Z'};

void main() {
  final clipboard = <String>[];
  setUp(() {
    clipboard.clear();
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(
      SystemChannels.platform,
      (call) async {
        if (call.method == 'Clipboard.setData') {
          clipboard.add((call.arguments as Map)['text'] as String);
        }
        return null;
      },
    );
  });

  group('paged reactions sheet', () {
    Future<TestHarness> scripted({required Object? totalCount}) async {
      final harness = await _ready();
      harness.backend
        ..on('GET', '/api/v1/reactions/POST/p1', (_) => {
              'total': 3,
              'breakdown': {'LIKE': 2, 'LOVE': 1},
            })
        ..on('GET', '/api/v1/reactions/POST/p1/actors/page', (request) {
          final cursor = request.url.queryParameters['cursor'];
          if (cursor == null) {
            return {
              'items': [_actor('u-a', 'LIKE'), _actor('u-b', 'LOVE')],
              'nextCursor': 'c1',
              'totalCount': totalCount,
            };
          }
          // totalCount is only ever filled on the first page.
          return {
            'items': [_actor('u-c', 'LIKE')],
            'nextCursor': null,
            'totalCount': null,
          };
        })
        ..on('GET', '/api/v1/users/summaries', (_) => [
              {'userId': 'u-a', 'handle': 'asha', 'displayName': 'Asha'},
              {'userId': 'u-b', 'handle': 'bilal', 'displayName': 'Bilal'},
              {'userId': 'u-c', 'handle': 'chen', 'displayName': 'Chen'},
            ]);
      return harness;
    }

    Future<void> pumpSheet(WidgetTester tester, TestHarness harness) async {
      await pumpScreen(
        tester,
        harness,
        const Scaffold(body: ReactionsSheet(targetType: 'POST', targetId: 'p1')),
      );
      await tester.pumpAndSettle();
    }

    testWidgets('first page, total, load more with the cursor, then the end', (tester) async {
      final harness = await scripted(totalCount: 1234);
      await pumpSheet(tester, harness);
      final l10n = await english();

      expect(find.text('Asha'), findsOneWidget);
      expect(find.text('Bilal'), findsOneWidget);
      expect(find.text('Chen'), findsNothing);
      // Locale-formatted, from the first page's totalCount.
      expect(find.text('1,234 people reacted'), findsOneWidget);
      expect(find.text(l10n.reactionsEnd), findsNothing);

      final first = harness.backend.calls('GET', '/api/v1/reactions/POST/p1/actors/page').single;
      expect(first.url.queryParameters.containsKey('cursor'), isFalse);
      expect(first.url.queryParameters.containsKey('type'), isFalse);

      await tester.tap(find.byKey(const Key('reactions-load-more')));
      await tester.pumpAndSettle();

      final calls = harness.backend.calls('GET', '/api/v1/reactions/POST/p1/actors/page');
      expect(calls, hasLength(2));
      expect(calls.last.url.queryParameters['cursor'], 'c1');
      expect(find.text('Chen'), findsOneWidget);
      // The second page's null total does not erase the first page's.
      expect(find.text('1,234 people reacted'), findsOneWidget);
      expect(find.text(l10n.reactionsEnd), findsOneWidget);
      expect(find.byKey(const Key('reactions-load-more')), findsNothing);
    });

    testWidgets('a null totalCount is not shown as zero', (tester) async {
      final harness = await scripted(totalCount: null);
      await pumpSheet(tester, harness);
      expect(find.text('Asha'), findsOneWidget);
      expect(find.byKey(const Key('reactions-total')), findsNothing);
      expect(find.textContaining('0 people'), findsNothing);
    });

    testWidgets('a type tab filters with type= and keeps it on the next page', (tester) async {
      final harness = await scripted(totalCount: 2);
      await pumpSheet(tester, harness);
      final l10n = await english();
      await tester.tap(find.text(l10n.reactionsTab(l10n.reactionsLike, 2)));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('reactions-load-more')).last);
      await tester.pumpAndSettle();
      final liked = harness.backend
          .calls('GET', '/api/v1/reactions/POST/p1/actors/page')
          .where((r) => r.url.queryParameters['type'] == 'LIKE')
          .toList();
      expect(liked, hasLength(2));
      expect(liked.last.url.queryParameters['cursor'], 'c1');
    });
  });

  group('post insights', () {
    Future<void> openInsights(WidgetTester tester, TestHarness harness) async {
      await pumpScreen(
        tester,
        harness,
        Scaffold(body: SingleChildScrollView(child: PostCard(post: _post(isOwn: true)))),
      );
      final l10n = await english();
      await tester.tap(find.byTooltip(l10n.postMoreOptions));
      await tester.pumpAndSettle();
      await tester.ensureVisible(find.byKey(const Key('post-menu-insights')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('post-menu-insights')));
      await tester.pumpAndSettle();
    }

    testWidgets('shows impressions and the estimated unique viewers, formatted', (tester) async {
      final harness = await _ready();
      harness.backend.on('GET', '/api/v1/posts/p1/insights', (_) => {
            'postId': 'p1',
            'reactions': 4,
            'comments': 2,
            'shares': 1,
            'reposts': 1,
            'quotes': 0,
            'impressions': 12345,
            'uniqueViewers': 9876,
            'asOf': '2026-03-01T10:00:00Z',
          });
      await openInsights(tester, harness);
      final l10n = await english();
      expect(find.text(l10n.postInsightsUniqueViewers), findsOneWidget);
      expect(
        find.descendant(of: find.byKey(const Key('post-insights-impressions')), matching: find.text('12,345')),
        findsOneWidget,
      );
      expect(
        find.descendant(of: find.byKey(const Key('post-insights-uniqueViewers')), matching: find.text('9,876')),
        findsOneWidget,
      );
      expect(find.byKey(const Key('post-insights-as-of')), findsOneWidget);
    });

    testWidgets('a 404 is a notice, not an error', (tester) async {
      final harness = await _ready();
      harness.backend.on(
        'GET',
        '/api/v1/posts/p1/insights',
        (_) => FakeBackend.json({'error': {'code': 'POST_NOT_FOUND', 'message': 'Post not found'}}, 404),
      );
      await openInsights(tester, harness);
      final l10n = await english();
      expect(find.byKey(const Key('post-insights-unavailable')), findsOneWidget);
      expect(find.text(l10n.postInsightsUnavailable), findsOneWidget);
    });

    testWidgets('is not offered on somebody else’s post', (tester) async {
      final harness = await _ready();
      await pumpScreen(
        tester,
        harness,
        Scaffold(body: SingleChildScrollView(child: PostCard(post: _post(isOwn: false)))),
      );
      final l10n = await english();
      await tester.tap(find.byTooltip(l10n.postMoreOptions));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('post-menu-insights')), findsNothing);
    });
  });

  group('data export parts', () {
    const requestId = '11111111-1111-4111-8111-111111111111';
    const statusPath = '/api/v1/users/me/data-requests';
    Map<String, Object?> export({int? parts}) => {
          'requestId': requestId,
          'type': 'EXPORT',
          'status': 'COMPLETED',
          'effectiveAt': null,
          'cancellable': false,
          'downloadable': true,
          'downloadExpiresAt': DateTime.now().toUtc().add(const Duration(days:1)).toIso8601String(),
          'exportPartCount': parts,
          'failureReason': null,
          'createdAt': '2026-03-01T10:00:00Z',
          'completedAt': '2026-03-01T10:05:00Z',
        };

    Future<void> confirmPassword(WidgetTester tester) async {
      final l10n = await english();
      await tester.enterText(find.byType(TextField), 'hunter22');
      await tester.tap(find.text(l10n.accountDataScreenGetLink));
      await tester.pumpAndSettle();
    }

    testWidgets('one download per part, each asking for its 1-based part', (tester) async {
      final harness = await _ready();
      harness.backend
        ..on('GET', '/api/v1/users/me/data-requests', (_) => [export(parts: 3)])
        ..on('POST', '/api/v1/users/me/export/$requestId/download', (request) => {
              'requestId': requestId,
              'url': 'https://files.example/part-${request.url.queryParameters['part']}',
              'part': int.parse(request.url.queryParameters['part'] ?? '1'),
              'partCount': 3,
              'urlExpiresAt': DateTime.now().toUtc().add(const Duration(minutes:10)).toIso8601String(),
              'archiveExpiresAt': DateTime.now().toUtc().add(const Duration(days:1)).toIso8601String(),
              'manifestSha256': null, 'partBytes': null,
            });
      await pumpScreen(tester, harness, const AccountDataScreen());
      await tester.pumpAndSettle();
      final l10n = await english();

      for (final part in [1, 2, 3]) {
        expect(find.byKey(Key('export-part-$requestId-$part')), findsOneWidget);
      }
      expect(find.text(l10n.accountDataScreenDownload), findsNothing);

      await tester.tap(find.byKey(const Key('export-part-$requestId-2')));
      await tester.pumpAndSettle();
      await confirmPassword(tester);

      final call = harness.backend.calls('POST', '/api/v1/users/me/export/$requestId/download').single;
      expect(call.url.queryParameters['part'], '2');
      expect(jsonDecode(call.body), {'password': 'hunter22'});
      expect(clipboard, isEmpty);
      await tester.tap(find.byKey(const Key('export-copy-confirmed-link')));
      await tester.pumpAndSettle();
      expect(clipboard, ['https://files.example/part-2']);
    });

    testWidgets('a single-part export keeps one download and sends no part', (tester) async {
      final harness = await _ready();
      harness.backend
        ..on('GET', '/api/v1/users/me/data-requests', (_) => [export(parts: 1)])
        ..on('POST', '/api/v1/users/me/export/$requestId/download', (_) => {
          'requestId': requestId, 'url': 'https://files.example/a', 'part':1, 'partCount':1,
          'urlExpiresAt':DateTime.now().toUtc().add(const Duration(minutes:10)).toIso8601String(),
          'archiveExpiresAt':DateTime.now().toUtc().add(const Duration(days:1)).toIso8601String(),
          'manifestSha256':null,'partBytes':null,
        });
      await pumpScreen(tester, harness, const AccountDataScreen());
      await tester.pumpAndSettle();
      final l10n = await english();

      expect(find.byKey(const Key('export-part-$requestId-1')), findsNothing);
      await tester.tap(find.text(l10n.accountDataScreenDownload));
      await tester.pumpAndSettle();
      await confirmPassword(tester);

      final call = harness.backend.calls('POST', '/api/v1/users/me/export/$requestId/download').single;
      expect(call.url.queryParameters.containsKey('part'), isFalse);
      expect(clipboard, isEmpty);
      await tester.tap(find.byKey(const Key('export-copy-confirmed-link')));
      await tester.pumpAndSettle();
      expect(clipboard, ['https://files.example/a']);
    });

    testWidgets('unconfirmed history exposes no download or request; Retry is read-only',
        (tester) async {
      final harness = await _ready();
      var reads = 0;
      harness.backend.on('GET', statusPath, (request) {
        expect(request.followRedirects, isFalse);
        reads++;
        switch (reads) {
          case 1:
            return {'partial': [export(parts: 1)]};
          case 2:
            return [export(parts: 1), {'requestId': requestId}];
          case 3:
            return [
              {...export(parts: 1), 'status': 'READY'}..remove('downloadable'),
            ];
          case 4:
            return [
              {...export(parts: 1), 'status': 'IN_PROGRESS'},
            ];
          default:
            return [
              {
                ...export(parts: null),
                'downloadable': false,
              },
            ];
        }
      });
      await pumpScreen(tester, harness, const AccountDataScreen());
      await tester.pumpAndSettle();
      final words = await english();
      for (var count = 1; count <= 4; count++) {
        expect(harness.backend.calls('GET', statusPath), hasLength(count));
        expect(find.text(words.stateErrorTitle), findsOneWidget);
        expect(find.text(words.settingsExportData), findsNothing);
        expect(find.text(words.accountDataScreenDownload), findsNothing);
        await tester.tap(find.text(words.actionRetry));
        await tester.pumpAndSettle();
      }
      expect(find.text(words.accountDataScreenStatusUnavailable), findsOneWidget);
      expect(find.text(words.accountDataScreenStatusExpired), findsNothing);
      expect(find.text(words.accountDataScreenStatusReady), findsNothing);
      expect(harness.backend.calls('POST', '/api/v1/users/me/export'), isEmpty);
      expect(harness.backend.calls('POST', '/api/v1/users/me/export/*/download'), isEmpty);
    });

    testWidgets('a legacy READY value without a native availability flag is not ready',
        (tester) async {
      final harness = await _ready();
      harness.backend.on('GET', statusPath, (_) => [
        {...export(parts: 1), 'status': 'READY'}..remove('downloadable'),
      ]);
      await pumpScreen(tester, harness, const AccountDataScreen());
      await tester.pumpAndSettle();
      final words = await english();
      expect(find.text(words.stateErrorTitle), findsOneWidget);
      expect(find.text(words.accountDataScreenStatusReady), findsNothing);
      expect(find.text(words.accountDataScreenDownload), findsNothing);
      expect(harness.backend.calls('POST', '/api/v1/users/me/export'), isEmpty);
    });

    testWidgets('same account new session cannot adopt an older download status',
        (tester) async {
      final harness = await _ready();
      final pending = Completer<Object?>();
      harness.backend.on('GET', statusPath, (_) => pending.future);
      await pumpScreen(tester, harness, const AccountDataScreen());
      await tester.pump();
      expect(harness.backend.calls('GET', statusPath), hasLength(1));
      await harness.services.api.setTokens(const TokenPair(
        accessToken: 'synthetic-relogin-access',
        refreshToken: 'synthetic-relogin-refresh',
      ));
      pending.complete([export(parts: 1)]);
      await tester.pumpAndSettle();
      final words = await english();
      expect(find.text(words.stateErrorTitle), findsOneWidget);
      expect(find.text(words.accountDataScreenStatusReady), findsNothing);
      expect(find.text(words.accountDataScreenDownload), findsNothing);
      expect(harness.backend.calls('GET', statusPath), hasLength(1));
      expect(harness.backend.calls('POST', '/api/v1/auth/refresh'), isEmpty);
    });

    testWidgets('a late status read after the current session retires stays unavailable',
        (tester) async {
      final harness = await _ready();
      final status = Completer<Object?>();
      harness.backend.on('GET', statusPath, (_) => status.future);
      await pumpScreen(tester, harness, const AccountDataScreen());
      await tester.pump();
      expect(harness.backend.calls('GET', statusPath), hasLength(1));
      await harness.services.api.clear();
      status.complete([export(parts: 1)]);
      await tester.pumpAndSettle();
      final words = await english();
      expect(find.text(words.stateErrorTitle), findsOneWidget);
      expect(find.text(words.accountDataScreenStatusReady), findsNothing);
      expect(find.text(words.accountDataScreenDownload), findsNothing);
      expect(harness.backend.calls('POST', '/api/v1/auth/refresh'), isEmpty);
    });

    test('DataRequest reads the contract names', () {
      final request = DataRequest.fromJson({
        ...export(parts: null),
        'type': 'DELETION',
        'status': 'CANCELLED',
        'downloadable': false,
        'effectiveAt': '2026-04-01T00:00:00Z',
      });
      expect(request.kind, 'DELETION');
      expect(request.isReady, isFalse);
      expect(request.isTerminal, isTrue);
      expect(request.scheduledFor, DateTime.utc(2026, 4, 1));
      expect(request.downloadParts, [1]);
    });
  });
}
