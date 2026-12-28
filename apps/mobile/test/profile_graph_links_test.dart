import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/features/home/composer_screen.dart';
import 'package:nexora_mobile/src/features/home/post_card.dart';
import 'package:nexora_mobile/src/features/notifications/notifications_screen.dart';
import 'package:nexora_mobile/src/features/profile/edit_profile_screen.dart';
import 'package:nexora_mobile/src/features/profile/people_list_screen.dart';
import 'package:nexora_mobile/src/models/post.dart';
import 'package:nexora_mobile/src/services/push_service.dart';

import 'support/harness.dart';
import 'support/own_profile_fixture.dart';

/// Native UUID follower rows one minute apart, newest first, and their authorized summaries.
String followerId(int i) =>
    '10000000-0000-4000-8000-${i.toString().padLeft(12, '0')}';
const graphTarget = '20000000-0000-4000-8000-000000000001';
const asha = '30000000-0000-4000-8000-000000000001';
List<Map<String, Object?>> members(int start, int count) => [
  for (var i = start; i < start + count; i++)
    {
      'userId': followerId(i),
      'handle': 'follower$i',
      'displayName': 'Follower $i',
      'since': DateTime.utc(
        2026,
        3,
        1,
        12,
      ).subtract(Duration(minutes: i)).toIso8601String(),
    },
];

void main() {
  group('people lists', () {
    testWidgets('resolve the handle, then page on before + beforeId', (
      tester,
    ) async {
      final harness = TestHarness();
      harness.backend
        ..on(
          'GET',
          '/api/v1/users/priya',
          (_) => {'userId': graphTarget, 'handle': 'priya', 'isSelf': false},
        )
        ..on('GET', '/api/v1/users/summaries', (r) {
          final ids = r.url.queryParametersAll['ids'] ?? const <String>[];
          return [
            for (final row in members(0, 31))
              if (ids.contains(row['userId']))
                {
                  'userId': row['userId'],
                  'handle': row['handle'],
                  'displayName': row['displayName'],
                  'verified': false,
                },
          ];
        })
        ..on(
          'GET',
          '/api/v1/graph/followers/$graphTarget',
          (request) => switch (request.url.queryParameters['beforeId']) {
            null => members(0, 30),
            _ when request.url.queryParameters['beforeId'] == followerId(29) =>
              members(30, 1),
            // An empty page is the end of a graph list.
            _ => <Object>[],
          },
        );
      await harness.boot();
      await pumpScreen(
        tester,
        harness,
        const PeopleListScreen(handle: 'priya', kind: PeopleListKind.followers),
      );
      await tester.pumpAndSettle();

      final first = harness.backend
          .calls('GET', '/api/v1/graph/followers/$graphTarget')
          .single
          .url
          .queryParameters;
      expect(first['limit'], '30');
      expect(first.containsKey('before'), isFalse);
      expect(find.text('Follower 0'), findsOneWidget);

      await tester.scrollUntilVisible(
        find.text('Follower 30'),
        600,
        scrollable: find.byType(Scrollable).last,
      );
      await tester.pumpAndSettle();
      final calls = harness.backend.calls(
        'GET',
        '/api/v1/graph/followers/$graphTarget',
      );
      expect(
        calls,
        hasLength(3),
        reason: 'the second page was not empty, so a third is asked for',
      );
      // The last row of the first page is the keyset: its `since` and its id.
      expect(
        calls[1].url.queryParameters['before'],
        '2026-03-01T11:31:00.000Z',
      );
      expect(calls[1].url.queryParameters['beforeId'], followerId(29));
      expect(calls[2].url.queryParameters['beforeId'], followerId(30));
    });

    testWidgets(
      'friends rows are hydrated through summaries, and an id skips the resolve',
      (tester) async {
        const id = '0b6c8f9e-1d2a-4c3b-9e8f-7a6b5c4d3e2f';
        final harness = TestHarness();
        harness.backend
          ..on(
            'GET',
            '/api/v1/graph/friends/$id',
            (r) => r.url.queryParameters['beforeId'] != null
                ? <Object>[]
                : [
                    {'userId': asha, 'since': '2026-03-01T12:00:00Z'},
                  ],
          )
          ..on(
            'GET',
            '/api/v1/users/summaries',
            (_) => [
              {
                'userId': asha,
                'handle': 'asha',
                'displayName': 'Asha',
                'verified': false,
              },
            ],
          );
        await harness.boot();
        await pumpScreen(
          tester,
          harness,
          const PeopleListScreen(handle: id, kind: PeopleListKind.friends),
        );
        await tester.pumpAndSettle();

        expect(harness.backend.calls('GET', '/api/v1/users/$id'), isEmpty);
        expect(find.text('Asha'), findsOneWidget);
        expect(find.text('@asha'), findsOneWidget);
      },
    );
  });

  group('display name', () {
    testWidgets(
      'is sent when changed, and a server refusal is shown localised under the field',
      (tester) async {
        final harness = TestHarness();
        harness.backend.on('GET', '/api/v1/users/me', (_) => ownProfile());
        harness.backend.on(
          'PATCH',
          '/api/v1/users/me/profile',
          (_) => FakeBackend.json({
            'error': {
              'code': 'VALIDATION_FAILED',
              'message': 'Validation failed.',
              'details': [
                {
                  'field': 'displayName',
                  'code': 'INVALID_CHARACTERS',
                  'message': 'English from the server.',
                },
              ],
            },
          }, 400),
        );
        await harness.boot();
        final l10n = await english();
        await pumpScreen(tester, harness, const EditProfileScreen());
        await tester.pumpAndSettle();
        await tester.scrollUntilVisible(
          find.byKey(const Key('edit-profile-display-name')),
          100,
          scrollable: find.byType(Scrollable).first,
        );

        final field = find.byKey(const Key('edit-profile-display-name'));
        expect(
          find.descendant(of: field, matching: find.text('Ankit Raj')),
          findsOneWidget,
        );
        await tester.enterText(field, 'Ankit R');
        await tester.tap(find.text(l10n.actionSave));
        await tester.pumpAndSettle();

        final body =
            jsonDecode(
                  harness.backend
                      .calls('PATCH', '/api/v1/users/me/profile')
                      .single
                      .body,
                )
                as Map;
        expect(body['displayName'], 'Ankit R');
        expect(find.text(l10n.editProfileDisplayNameInvalid), findsOneWidget);
        expect(find.text('English from the server.'), findsNothing);
      },
    );

    testWidgets(
      'an unchanged name is not sent, and a blank one is refused locally',
      (tester) async {
        final harness = TestHarness();
        var current = ownProfile();
        harness.backend
          ..on('GET', '/api/v1/users/me', (_) => current)
          ..on('PATCH', '/api/v1/users/me/profile', (r) {
            current = applyOwnPatch(
              current,
              Map<String, dynamic>.from(jsonDecode(r.body) as Map),
            );
            return current;
          });
        await harness.boot();
        final l10n = await english();
        // Pushed over a host page, because a successful save pops the screen.
        await pumpScreen(
          tester,
          harness,
          Builder(
            builder: (context) => Scaffold(
              body: TextButton(
                onPressed: () => Navigator.of(context).push(
                  MaterialPageRoute<void>(
                    builder: (_) => const EditProfileScreen(),
                  ),
                ),
                child: const Text('open'),
              ),
            ),
          ),
        );
        await tester.tap(find.text('open'));
        await tester.pumpAndSettle();
        await tester.scrollUntilVisible(
          find.byKey(const Key('edit-profile-display-name')),
          100,
          scrollable: find.byType(Scrollable).first,
        );

        await tester.enterText(
          find.byKey(const Key('edit-profile-display-name')),
          '   ',
        );
        await tester.tap(find.text(l10n.actionSave));
        await tester.pumpAndSettle();
        expect(find.text(l10n.editProfileDisplayNameBlank), findsOneWidget);
        expect(
          harness.backend.calls('PATCH', '/api/v1/users/me/profile'),
          isEmpty,
        );

        await tester.enterText(
          find.byKey(const Key('edit-profile-display-name')),
          'Ankit Raj',
        );
        await tester.scrollUntilVisible(
          find.byKey(const Key('edit-profile-bio')),
          100,
          scrollable: find.byType(Scrollable).first,
        );
        await tester.ensureVisible(find.byKey(const Key('edit-profile-bio')));
        await tester.enterText(
          find.byKey(const Key('edit-profile-bio')),
          'Unrelated bio edit',
        );
        await tester.pumpAndSettle();
        await tester.tap(find.text(l10n.actionSave));
        await tester.pumpAndSettle();
        final body =
            jsonDecode(
                  harness.backend
                      .calls('PATCH', '/api/v1/users/me/profile')
                      .single
                      .body,
                )
                as Map;
        expect(body.containsKey('displayName'), isFalse);
        expect(find.text(l10n.editProfileUpdated), findsOneWidget);
      },
    );

    test(
      'local rules count code points and refuse invisible characters',
      () async {
        final l10n = await english();
        expect(displayNameProblem(l10n, 'Asha', 5), isNull);
        // Five emoji are five characters to the server, though ten UTF-16 units.
        expect(displayNameProblem(l10n, '😀😀😀😀😀', 5), isNull);
        expect(
          displayNameProblem(l10n, 'Ashaaa', 5),
          l10n.editProfileDisplayNameTooLong(5),
        );
        expect(
          displayNameProblem(l10n, 'Nexora\u202ESupport', 50),
          l10n.editProfileDisplayNameInvalid,
        );
        // Joiners are allowed: Indic scripts and multi-person emoji need them.
        expect(displayNameProblem(l10n, 'क्\u200Dष', 50), isNull);
      },
    );
  });

  group('link preview', () {
    testWidgets('renders on the post card and copies the link', (tester) async {
      String? copied;
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(SystemChannels.platform, (call) async {
            if (call.method == 'Clipboard.setData') {
              copied = (call.arguments as Map)['text'] as String?;
            }
            return null;
          });
      final harness = TestHarness();
      await harness.boot();
      final l10n = await english();
      final post = Post.fromJson({
        'id': 'p1',
        'authorId': 'u-priya',
        'authorHandle': 'priya',
        'authorDisplayName': 'Priya',
        'body': 'Read this',
        'createdAt': DateTime.now().toUtc().toIso8601String(),
        'canReply': true,
        'linkPreview': {
          'url': 'https://example.org/story',
          'title': 'A story worth reading',
          'description': 'What it is about.',
          'imageUrl': null,
          'siteName': null,
        },
      });
      await pumpScreen(
        tester,
        harness,
        Scaffold(
          body: SingleChildScrollView(child: PostCard(post: post)),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('A story worth reading'), findsOneWidget);
      expect(find.text('What it is about.'), findsOneWidget);
      expect(find.text('example.org'), findsOneWidget);
      await tester.tap(find.byKey(const Key('link-preview')));
      await tester.pumpAndSettle();
      expect(copied, 'https://example.org/story');
      expect(find.text(l10n.postLinkCopied), findsOneWidget);
    });
  });

  group('scheduling', () {
    Future<void> pumpComposer(WidgetTester tester, {bool? canSchedule}) async {
      final harness = TestHarness();
      harness.backend.on(
        'GET',
        '/api/v1/users/me',
        (_) => {...viewerProfile, 'canSchedulePosts': ?canSchedule},
      );
      await harness.boot();
      await pumpScreen(tester, harness, const ComposerScreen());
      await tester.pumpAndSettle();
    }

    testWidgets(
      'the scheduler is hidden when the profile says the account cannot schedule',
      (tester) async {
        await pumpComposer(tester, canSchedule: false);
        expect(find.byKey(const Key('composer-schedule')), findsNothing);
      },
    );

    testWidgets('the scheduler is offered to a creator', (tester) async {
      await pumpComposer(tester, canSchedule: true);
      expect(find.byKey(const Key('composer-schedule')), findsOneWidget);
    });
  });

  group('DATA_REQUEST_READY', () {
    testWidgets('opens the account data screen', (tester) async {
      final harness = TestHarness();
      harness.backend.on(
        'GET',
        '/api/v1/notifications',
        (_) => {
          'items': [
            {
              'id': 'n1',
              'category': 'DATA_REQUEST_READY',
              'targetType': 'DATA_REQUEST',
              'targetId': 'r1',
              'read': false,
              'createdAt': DateTime.now().toUtc().toIso8601String(),
            },
          ],
        },
      );
      await harness.boot();
      final l10n = await english();
      await pumpScreen(tester, harness, const NotificationsScreen());
      await tester.pumpAndSettle();

      await tester.tap(find.text(l10n.notificationDataRequestReady));
      await tester.pumpAndSettle();
      expect(find.text('route:/settings/data'), findsOneWidget);
    });

    test('a push for it maps the web path to the data screen', () {
      expect(pushTargetRoute('/settings/account'), '/settings/data');
    });
  });
}
