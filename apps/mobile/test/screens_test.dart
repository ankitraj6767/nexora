import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/features/onboarding/onboarding_screen.dart';
import 'package:nexora_mobile/src/features/pages/page_roles_screen.dart';
import 'package:nexora_mobile/src/features/profile/profile_screen.dart';
import 'package:nexora_mobile/src/features/settings/standing_screen.dart';
import 'package:nexora_mobile/src/widgets/post_media.dart';

import 'support/harness.dart';
import 'support/own_profile_fixture.dart';

Map<String, Object?> limitedStatus() => {
  'inGoodStanding': false,
  'activeStrikes': 1,
  'activeStrikeWeight': 1,
  'restrictions': [
    {'capability': 'POST_CREATE', 'expiresAt': '2026-12-01T00:00:00Z'},
  ],
  'notices': [
    {
      'decisionId': '019b9b68-71b1-7a3b-8dd1-40d3a9c41001',
      'enforcementId': '019b9b68-71b1-7a3b-8dd1-40d3a9c41003',
      'action': 'WARN',
      'appealable': true,
      'reason': 'Spam in comments',
      'policyRule': 'SPAM.1',
      'createdAt': '2026-09-01T00:00:00Z',
    },
  ],
};

void main() {
  group('account standing and appeals', () {
    testWidgets(
      'files an appeal against an appealable decision, then shows its status',
      (tester) async {
        final harness = TestHarness();
        final appeals = <Map<String, Object?>>[];
        harness.backend
          ..on('GET', '/api/v1/account-status', (_) => limitedStatus())
          ..on('GET', '/api/v1/appeals', (_) => appeals)
          ..on('POST', '/api/v1/appeals', (request) {
            final body = jsonDecode(request.body) as Map<String, dynamic>;
            appeals.add({
              'appealId': '019b9b68-71b1-7a3b-8dd1-40d3a9c41002',
              'decisionId': body['decisionId'],
              'status': 'RECEIVED',
              'createdAt': '2026-09-02T00:00:00Z',
              'slaDeadline': '2026-09-09T00:00:00Z',
            });
            return FakeBackend.json({
              'appealId': '019b9b68-71b1-7a3b-8dd1-40d3a9c41002',
              'slaDeadline': '2026-09-09T00:00:00Z',
            }, 201);
          });
        await harness.boot();
        final l10n = await english();
        await pumpScreen(tester, harness, const StandingScreen());
        await tester.pumpAndSettle();

        expect(find.text(l10n.standingLimited), findsOneWidget);
        expect(find.text('Spam in comments'), findsOneWidget);
        await tester.tap(find.text(l10n.appealAction));
        await tester.pumpAndSettle();

        expect(find.byType(AppealForm), findsOneWidget);
        await tester.enterText(
          find.byType(TextField),
          '  It was a link to my own shop.  ',
        );
        await tester.tap(find.text(l10n.appealSubmit));
        await tester.pumpAndSettle();

        final body = jsonDecode(
          harness.backend.calls('POST', '/api/v1/appeals').single.body,
        );
        expect(body, {
          'decisionId': '019b9b68-71b1-7a3b-8dd1-40d3a9c41001',
          'statement': 'It was a link to my own shop.',
        });
        // One appeal per decision: the button is replaced by the appeal's status.
        expect(find.text(l10n.appealAction), findsNothing);
        expect(find.text(l10n.appealStatusReceived), findsWidgets);
      },
    );

    testWidgets(
      'a non-appealable decision says so instead of offering a button',
      (tester) async {
        final harness = TestHarness();
        final status = limitedStatus();
        ((status['notices'] as List).single as Map)['appealable'] = false;
        harness.backend
          ..on('GET', '/api/v1/account-status', (_) => status)
          ..on('GET', '/api/v1/appeals', (_) => <Object>[]);
        await harness.boot();
        final l10n = await english();
        await pumpScreen(tester, harness, const StandingScreen());
        await tester.pumpAndSettle();
        expect(find.text(l10n.appealAction), findsNothing);
        expect(find.text(l10n.appealNotAvailable), findsOneWidget);
      },
    );
  });

  testWidgets(
    'page roles: roster from GET /roles, your own row cannot be changed',
    (tester) async {
      final harness = TestHarness();
      var removed = false;
      harness.backend
        ..on(
          'GET',
          '/api/v1/pages/pg1',
          (_) => {
            'id': 'pg1',
            'name': 'Chai Co',
            'slug': 'chai',
            'ownerUserId': 'u-me',
            'viewerRole': 'ADMIN',
            'state': 'PUBLISHED',
            'followerCount': 0,
            'viewerFollows': false,
            'verified': false,
            'canPublish': true,
            'createdAt': '2026-01-01T00:00:00Z',
          },
        )
        ..on(
          'GET',
          '/api/v1/pages/pg1/roles',
          (_) => [
            {
              'userId': 'u-me',
              'role': 'ADMIN',
              'handle': 'ankit',
              'displayName': 'Ankit Raj',
              'since': '2026-01-01T00:00:00Z',
            },
            if (!removed)
              {
                'userId': 'u-e',
                'role': 'EDITOR',
                'handle': 'esha',
                'displayName': 'Esha',
                'since': '2026-01-01T00:00:00Z',
              },
          ],
        )
        ..on('DELETE', '/api/v1/pages/pg1/roles/u-e', (_) {
          removed = true;
          return http.Response('', 204);
        });
      await harness.boot();
      final l10n = await english();
      await pumpScreen(tester, harness, const PageRolesScreen(pageId: 'pg1'));
      await tester.pumpAndSettle();

      expect(find.text('Esha'), findsOneWidget);
      expect(find.text(l10n.pageRolesYou(l10n.pageRoleAdmin)), findsOneWidget);
      final own = tester.widget<IconButton>(
        find.ancestor(
          of: find.byTooltip(l10n.pageRolesCannotChangeSelf),
          matching: find.byType(IconButton),
        ),
      );
      expect(own.onPressed, isNull);

      await tester.tap(find.byTooltip(l10n.pageRolesManage('Esha')));
      await tester.pumpAndSettle();
      await tester.tap(find.text(l10n.pageRolesRemove));
      await tester.pumpAndSettle();
      await tester.tap(find.text(l10n.actionRemove));
      await tester.pumpAndSettle();
      expect(
        harness.backend.calls('DELETE', '/api/v1/pages/pg1/roles/u-e'),
        hasLength(1),
      );
      expect(find.text('Esha'), findsNothing);
    },
  );

  group('profile', () {
    Map<String, Object?> priya() => {
      'userId': 'u-priya',
      'handle': 'priya',
      'displayName': 'Priya',
      'isSelf': false,
      'canMessage': true,
      'followerCount': 10,
    };

    testWidgets(
      'Posts, Media and Tagged tabs, each loading from its own endpoint',
      (tester) async {
        final harness = TestHarness();
        Map<String, Object?> postJson(String id, {bool media = false}) => {
          'id': id,
          'authorId': 'u-priya',
          'authorDisplayName': 'Priya',
          'body': 'post $id',
          'createdAt': DateTime.now().toUtc().toIso8601String(),
          'media': [
            if (media) {'id': 'a-$id', 'kind': 'IMAGE', 'status': 'PENDING'},
          ],
          'isOwn': false,
          'canReply': true,
          'allowReshare': true,
          'viewerBookmarked': false,
          'reactionCount': 0,
          'commentCount': 0,
          'shareCount': 0,
        };
        harness.backend
          ..on('GET', '/api/v1/users/priya', (_) => priya())
          ..on(
            'GET',
            '/api/v1/posts/by/u-priya/page',
            (_) => {
              'items': [
                {
                  ...postJson('p1'),
                  'id': '00000000-0000-4000-8000-000000000201',
                  'state': 'PUBLISHED',
                  'pendingApproval': false,
                },
              ],
              'nextCursor': null,
              'totalCount': null,
              'empty': false,
            },
          )
          ..on(
            'GET',
            '/api/v1/posts/by/u-priya/media',
            (_) => {
              'items': [postJson('m1', media: true)],
              'nextCursor': null,
              'totalCount': null,
            },
          )
          ..on(
            'GET',
            '/api/v1/posts/tagged/u-priya',
            (_) => {
              'items': [postJson('t1')],
              'nextCursor': null,
              'totalCount': null,
            },
          );
        await harness.boot();
        final l10n = await english();
        await pumpScreen(tester, harness, const ProfileScreen(handle: 'priya'));
        await tester.pumpAndSettle();

        final tabs = find.byKey(const Key('profile-tabs'));
        for (final label in [
          l10n.profilePosts,
          l10n.profileTabMedia,
          l10n.profileTabTagged,
        ]) {
          expect(
            find.descendant(of: tabs, matching: find.text(label)),
            findsOneWidget,
            reason: label,
          );
        }
        expect(find.text('post p1'), findsOneWidget);
        // Lazy: the other tabs have not been fetched yet.
        expect(
          harness.backend.calls('GET', '/api/v1/posts/tagged/u-priya'),
          isEmpty,
        );

        // Fixed pumps rather than settling: a still-processing media tile animates until it is ready.
        Future<void> settleTab() async {
          for (var i = 0; i < 6; i++) {
            await tester.pump(const Duration(milliseconds: 100));
          }
        }

        await tester.tap(
          find.descendant(of: tabs, matching: find.text(l10n.profileTabMedia)),
        );
        await settleTab();
        expect(
          harness.backend.calls('GET', '/api/v1/posts/by/u-priya/media'),
          hasLength(1),
        );
        expect(find.byType(PostMediaGrid), findsOneWidget);

        await tester.tap(
          find.descendant(of: tabs, matching: find.text(l10n.profileTabTagged)),
        );
        await settleTab();
        expect(
          harness.backend.calls('GET', '/api/v1/posts/tagged/u-priya'),
          hasLength(1),
        );
        expect(find.text('post t1'), findsOneWidget);
      },
    );

    testWidgets(
      'offline, a recently viewed profile opens from the cache and says so',
      (tester) async {
        final harness = TestHarness();
        harness.backend
          ..on('GET', '/api/v1/users/priya', (_) => priya())
          ..on(
            'GET',
            '/api/v1/posts/by/u-priya/page',
            (_) => {'items': <Object>[]},
          );
        await harness.boot();
        final l10n = await english();

        // Online visit populates the LRU…
        await harness.services.profiles.byHandleCached('priya');
        await tester.pump();
        harness.backend.offline = true;

        await pumpScreen(tester, harness, const ProfileScreen(handle: 'priya'));
        await tester.pumpAndSettle();
        expect(find.text(l10n.profileSavedCopy), findsOneWidget);
        expect(find.text('Priya'), findsWidgets);
      },
    );

    test(
      'the LRU keeps the most recently used profiles and forgets on 404',
      () async {
        final harness = TestHarness();
        await harness.boot();
        final store = harness.services.store;
        for (var i = 0; i < 25; i++) {
          await store.writeCachedProfile('user$i', {'userId': 'id$i'});
        }
        // Re-use an old one so it survives eviction.
        await store.readCachedProfile('user5');
        await store.writeCachedProfile('user5', {'userId': 'id5'});
        expect(
          await store.readCachedProfile('user0'),
          isNull,
          reason: 'evicted',
        );
        expect(await store.readCachedProfile('user24'), isNotNull);
        expect(await store.readCachedProfile('user5'), isNotNull);

        harness.backend.on(
          'GET',
          '/api/v1/users/user24',
          (_) => FakeBackend.json({
            'error': {'code': 'NOT_FOUND', 'message': 'gone'},
          }, 404),
        );
        await expectLater(
          harness.services.profiles.byHandleCached('user24'),
          throwsA(anything),
        );
        expect(await store.readCachedProfile('user24'), isNull);
      },
    );
  });

  group('onboarding', () {
    TestHarness onboardingHarness() {
      final harness = TestHarness();
      final categories = <Map<String, Object?>>[
        {'category': 'MESSAGE', 'inApp': true, 'push': true, 'email': false},
        {'category': 'REPLY', 'inApp': false, 'push': false, 'email': false},
        {'category': 'REACTION', 'inApp': true, 'push': false, 'email': false},
      ];
      Map<String, Object?> preferences() => {
        'pushAvailable': true,
        'emailAvailable': false,
        'customised': true,
        'previewMode': 'GENERIC',
        'quietHoursStart': null,
        'quietHoursEnd': null,
        'categories': categories,
      };
      harness.backend
        ..on(
          'GET',
          '/api/v1/users/me',
          (_) => ownProfile({'bio': null, 'locationText': null}),
        )
        ..on(
          'GET',
          '/api/v1/users/me/notification-preferences',
          (_) => preferences(),
        )
        ..on('PATCH', '/api/v1/users/me/notification-preferences', (request) {
          final changed =
              jsonDecode(request.body)['categories'] as Map<String, dynamic>;
          for (final row in categories) {
            final channels = changed[row['category']];
            if (channels is List) {
              row['inApp'] = channels.contains('IN_APP');
              row['push'] = channels.contains('PUSH');
              row['email'] = channels.contains('EMAIL');
            }
          }
          return preferences();
        });
      return harness;
    }

    testWidgets(
      'photo and notification steps are skippable, and nothing asks the OS cold',
      (tester) async {
        final harness = onboardingHarness();
        await harness.boot();
        final l10n = await english();
        await pumpScreen(tester, harness, const OnboardingScreen());
        await tester.pumpAndSettle();

        await tester.tap(find.text(l10n.actionNext)); // welcome
        await tester.pumpAndSettle();
        expect(find.text(l10n.onboardingNameTitle), findsOneWidget);
        await tester.tap(
          find.text(l10n.onboardingNotNow),
        ); // keep the name chosen at registration
        await tester.pumpAndSettle();
        expect(find.text(l10n.onboardingPhotoTitle), findsOneWidget);
        await tester.tap(find.text(l10n.onboardingNotNow));
        await tester.pumpAndSettle();
        expect(find.text(l10n.onboardingHandleTitle), findsOneWidget);
        await tester.tap(
          find.text(l10n.onboardingNotNow),
        ); // keep the handle chosen at registration
        await tester.pumpAndSettle();
        expect(find.text(l10n.onboardingProfileTitle), findsOneWidget);
        expect(
          tester
              .widget<FilledButton>(
                find.byKey(const Key('onboarding-profile-next')),
              )
              .onPressed,
          isNull,
          reason: 'empty optional details are skipped, not falsely completed',
        );
        await tester.tap(
          find.text(l10n.onboardingNotNow),
        ); // explicit optional empty skip
        await tester.pumpAndSettle();
        expect(find.text(l10n.onboardingInterestsTitle), findsOneWidget);
        await tester.tap(find.text(l10n.onboardingNotNow));
        await tester.pumpAndSettle();
        expect(find.text(l10n.onboardingLanguagesTitle), findsOneWidget);
        await tester.tap(find.text(l10n.onboardingNotNow));
        await tester.pumpAndSettle();
        expect(find.text(l10n.onboardingPeopleTitle), findsOneWidget);
        await tester.tap(find.text(l10n.actionNext));
        await tester.pumpAndSettle();
        expect(find.text(l10n.onboardingCommunitiesTitle), findsOneWidget);
        await tester.tap(find.text(l10n.onboardingNotNow));
        await tester.pumpAndSettle();

        expect(find.text(l10n.onboardingNotificationsTitle), findsOneWidget);
        // Only the curated categories the server actually has.
        expect(find.byType(SwitchListTile), findsNWidgets(2));
        await tester.tap(find.text(l10n.onboardingNotNow));
        await tester.pumpAndSettle();
        expect(find.text(l10n.onboardingPrivacyTitle), findsOneWidget);

        expect(
          harness.push.prompts.where((prompt) => prompt),
          isEmpty,
          reason: 'no OS permission prompt',
        );
        expect(
          harness.backend.calls(
            'PATCH',
            '/api/v1/users/me/notification-preferences',
          ),
          isEmpty,
        );
        expect(
          harness.backend.calls('PATCH', '/api/v1/users/me/profile'),
          isEmpty,
        );
        expect(
          harness.backend.calls('PATCH', '/api/v1/users/me/handle'),
          isEmpty,
        );
        expect(
          harness.backend.calls('PUT', '/api/v1/users/me/interests'),
          isEmpty,
        );
        expect(
          harness.backend.calls('PATCH', '/api/v1/users/me/preferences'),
          isEmpty,
        );
      },
    );

    testWidgets(
      'continuing from the notifications step writes the chosen categories',
      (tester) async {
        final harness = onboardingHarness();
        await harness.boot();
        final l10n = await english();
        await pumpScreen(tester, harness, const OnboardingScreen());
        await tester.pumpAndSettle();
        for (final (index, label) in [
          l10n.actionNext, // welcome
          l10n.onboardingNotNow, // display name
          l10n.onboardingNotNow, // photo
          l10n.onboardingNotNow, // username
          l10n.onboardingNotNow, // empty optional profile: explicit skip
          l10n.onboardingNotNow, // interests
          l10n.onboardingNotNow, // languages
          l10n.actionNext, // people
          l10n.onboardingNotNow, // communities
        ].indexed) {
          if (index == 4) {
            expect(find.text(l10n.onboardingProfileTitle), findsOneWidget);
            expect(
              tester
                  .widget<FilledButton>(
                    find.byKey(const Key('onboarding-profile-next')),
                  )
                  .onPressed,
              isNull,
            );
          }
          await tester.tap(find.text(label).first);
          await tester.pumpAndSettle();
        }
        // Turn replies on, then continue. In a build without push configured the button is plain "Next"
        // and no OS prompt is possible; with push it is "Turn on" and prompts only here.
        await tester.tap(find.byType(SwitchListTile).last);
        await tester.pump();
        await tester.tap(find.widgetWithText(FilledButton, l10n.actionNext));
        await tester.pumpAndSettle();

        final body =
            jsonDecode(
                  harness.backend
                      .calls(
                        'PATCH',
                        '/api/v1/users/me/notification-preferences',
                      )
                      .single
                      .body,
                )
                as Map<String, dynamic>;
        final categories = body['categories'] as Map<String, dynamic>;
        expect(categories['REPLY'], contains('IN_APP'));
        expect(
          categories['MESSAGE'],
          contains('PUSH'),
          reason: 'unavailable push preference is preserved',
        );
        expect(
          categories.containsKey('REACTION'),
          isFalse,
          reason: 'not offered here, so not touched',
        );
        expect(find.text(l10n.onboardingPrivacyTitle), findsOneWidget);
      },
    );
  });
}
