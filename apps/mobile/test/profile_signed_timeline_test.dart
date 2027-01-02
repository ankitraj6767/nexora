import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/features/home/home_shell.dart';
import 'package:nexora_mobile/src/features/home/post_card.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/profile/profile_screen.dart';
import 'package:nexora_mobile/src/l10n/generated/app_localizations.dart';

import 'support/harness.dart';

const target = '00000000-0000-4000-8000-000000000101';
const legacy = '/api/v1/posts/by/$target', timeline = '$legacy/page';
const own = '/api/v1/posts/mine/page';
const token = 'opaque+/=%?Ω', next = 'next+opaque/signed=';
String id(int n) => '00000000-0000-4000-8000-${n.toString().padLeft(12, '0')}';
String body(int n) => 'Synthetic post $n';
Map<String, Object?> row(
  int n, {
  String author = target,
  bool isOwn = false,
  bool byPage = false,
  String date = '2026-12-01T00:00:00.123456Z',
}) => {
  'id': id(100 + n),
  'authorId': byPage ? null : author,
  'authorHandle': byPage ? null : 'fixture_author',
  'authorDisplayName': byPage ? null : 'Synthetic author',
  'body': body(n),
  'createdAt': date,
  if (byPage)
    'authorPage': {
      'pageId': id(999),
      'slug': 'synthetic-page',
      'name': 'Synthetic Page',
      'verified': false,
    },
  'media': <Object>[],
  'isOwn': isOwn,
  'canReply': true,
  'allowReshare': true,
  'viewerBookmarked': false,
  'reactionCount': 0,
  'commentCount': 0,
  'shareCount': 0,
  'state': 'PUBLISHED',
  'pendingApproval': false,
  'audience': 'PUBLIC',
  'kind': 'POST',
};
Map<String, Object?> page(List<Object?> rows, {String? cursor}) => {
  'items': rows,
  'nextCursor': cursor,
  'totalCount': null,
  'empty': rows.isEmpty,
};
Object error(int status, String code) => FakeBackend.json({
  'error': {'code': code, 'message': 'Synthetic posts error'},
}, status);

class Fixture {
  Fixture() {
    addTearDown(h.services.dispose);
    h.backend
      ..on(
        'GET',
        '/api/v1/users/fixture_author',
        (_) => {
          'userId': target,
          'handle': 'fixture_author',
          'displayName': 'Synthetic Profile',
          'isSelf': false,
          'canMessage': true,
          'followerCount': 1,
        },
      )
      ..on('GET', legacy, (_) => <Object>[])
      ..on('GET', timeline, (_) => page([]))
      ..on('GET', own, (_) => page([]));
  }
  final h = TestHarness();
  Future<void> open(WidgetTester t, {bool mine = false}) async {
    await bootApp(t, h);
    await t.pumpAndSettle();
    GoRouter.of(
      t.element(find.byType(HomeShell)),
    ).go(mine ? '/me' : '/u/fixture_author');
    await t.pumpAndSettle();
    expect(find.byType(ProfileScreen), findsOneWidget);
  }

  List<String?> cursors([String path = timeline]) => h.backend
      .calls('GET', path)
      .map((r) => r.url.queryParameters['cursor'])
      .toList();
}

Finder postsScroll() => find
    .descendant(
      of: find.byKey(const Key('profile-posts-list')),
      matching: find.byType(Scrollable),
    )
    .first;

Future<void> reveal(WidgetTester t, Finder f, {double delta = 200}) async {
  if (f.evaluate().isEmpty) {
    await t.scrollUntilVisible(f, delta, scrollable: postsScroll());
  }
  await t.ensureVisible(f);
}

Future<void> tap(WidgetTester t, Finder f) async {
  await reveal(t, f);
  await t.pumpAndSettle();
  expect(f.hitTestable(), findsOneWidget);
  await t.tap(f);
  await t.pumpAndSettle();
}

void main() {
  testWidgets(
    'registered profile Posts native signed continuation rather than legacy bounded timeline',
    (t) async {
      final f = Fixture();
      f.h.backend.on('GET', timeline, (r) {
        final c = r.url.queryParameters['cursor'];
        if (c == null) {
          expect(r.url.queryParameters, {'limit': '20'});
          return page([row(3)], cursor: token);
        }
        expect(r.url.queryParameters, {'limit': '20', 'cursor': token});
        return page([row(2)]);
      });
      await f.open(t);
      expect(f.cursors(), [null]);
      expect(f.h.backend.calls('GET', legacy), isEmpty);
      await tap(t, find.byKey(const Key('profile-posts-load-more')));
      expect(f.cursors(), [null, token]);
      expect(find.text(body(2)), findsOneWidget);
      expect(
        f.h.backend.calls('GET', '/api/v1/users/fixture_author'),
        hasLength(1),
      );
      expect(f.h.backend.calls('GET', legacy), isEmpty);
    },
  );

  test(
    'exact native visible anchor and author/Page byline projection rejects malformed receipt',
    () async {
      final f = Fixture();
      await f.h.boot();
      final valid = page([row(3), row(2, byPage: true)], cursor: token);
      final invalid = <Object>[
        [row(3)],
        {...valid}..remove('nextCursor'),
        {...valid}..remove('totalCount'),
        {...valid}..remove('empty'),
        {...valid, 'totalCount': 2},
        {...valid, 'empty': true},
        {...valid, 'nextCursor': ' '},
        page([], cursor: token),
        page([row(3), row(3)]),
        page([row(2), row(3)]),
        page([row(3, author: id(5))]),
        page([row(3, isOwn: true)]),
        page([
          {...row(3, byPage: true), 'authorId': target},
        ]),
        page([
          {...row(3, byPage: true), 'authorHandle': 'operator'},
        ]),
        page([
          {...row(3), 'state': 'PENDING_APPROVAL', 'pendingApproval': true},
        ]),
        page([row(3, date: '2026-02-30T00:00:00Z')]),
        page([row(3, date: '2026-12-01T00:00:00.1234567Z')]),
        page([for (var n = 21; n > 0; n--) row(n)]),
      ];
      invalid.addAll([
        page([
          {...row(3, byPage: true), 'authorDisplayName': 'Unexpected operator'},
        ]),
        page([
          {
            ...row(3, byPage: true),
            'authorPage': null,
            'authorHandle': 'partial_operator',
          },
        ]),
        page([
          {
            ...row(3, byPage: true),
            'authorPage': null,
            'authorDisplayName': 'Partial identity',
          },
        ]),
        page([
          {
            ...row(3, byPage: true),
            'authorPage': {
              'pageId': id(999),
              'slug': 'synthetic-page',
              'name': '   ',
              'verified': false,
            },
          },
        ]),
      ]);
      for (final raw in invalid) {
        f.h.backend.on('GET', timeline, (_) => raw);
        await expectLater(
          f.h.services.posts.byAuthorPagedExact(target, viewerOwn: false),
          throwsFormatException,
        );
      }
      f.h.backend.on('GET', timeline, (_) => valid);
      final result = await f.h.services.posts.byAuthorPagedExact(
        target,
        viewerOwn: false,
      );
      expect(result.items.map((p) => p.id), [id(103), id(102)]);
      expect(result.items.last.authorPage?.name, 'Synthetic Page');
      expect(result.items.last.authorId, isEmpty);
      expect(result.nextCursor, token);
      await expectLater(
        f.h.services.posts.byAuthorPagedExact(
          target,
          viewerOwn: false,
          cursor: token,
        ),
        throwsFormatException,
      );
      expect(f.h.backend.calls('GET', legacy), isEmpty);
      expect(f.h.backend.calls('GET', own), isEmpty);
    },
  );

  testWidgets(
    'registered own profile uses distinct native mine lane and actual Page byline without personal operator',
    (t) async {
      final f = Fixture();
      f.h.backend.on('GET', own, (r) {
        final c = r.url.queryParameters['cursor'];
        if (c == null) {
          return page([
            row(3, author: 'u-me', isOwn: true, byPage: true),
          ], cursor: token);
        }
        expect(c, token);
        return page([row(2, author: 'u-me', isOwn: true)]);
      });
      await f.open(t, mine: true);
      expect(f.cursors(own), [null]);
      expect(f.cursors(), isEmpty);
      expect(find.text('Synthetic Page'), findsOneWidget);
      final card = t.widget<PostCard>(find.byType(PostCard).first);
      expect(card.post.authorPage?.name, 'Synthetic Page');
      expect(card.post.authorId, isEmpty);
      await tap(t, find.byKey(const Key('profile-posts-load-more')));
      expect(f.cursors(own), [null, token]);
      expect(find.text(body(2)), findsOneWidget);
      expect(f.h.backend.calls('GET', '/api/v1/posts/by/u-me'), isEmpty);
      expect(f.h.backend.calls('GET', '/api/v1/posts/by/u-me/page'), isEmpty);
    },
  );

  testWidgets(
    '503 and 429 retry same cursor; INVALID_CURSOR explicit restart preserves visible rows after failed fresh',
    (t) async {
      final f = Fixture();
      var reads = 0, attempts = 0;
      f.h.backend.on('GET', timeline, (r) {
        final c = r.url.queryParameters['cursor'];
        if (c == null) {
          return switch (++reads) {
            1 => page([row(3)], cursor: token),
            2 => error(503, 'DEPENDENCY_UNAVAILABLE'),
            _ => page([row(2)]),
          };
        }
        expect(c, token);
        return switch (++attempts) {
          1 => error(503, 'DEPENDENCY_UNAVAILABLE'),
          2 => error(429, 'RATE_LIMITED'),
          _ => error(400, 'INVALID_CURSOR'),
        };
      });
      await f.open(t);
      final l = await english();
      await tap(t, find.byKey(const Key('profile-posts-load-more')));
      await tap(t, find.text(l.stateLoadMoreFailed));
      await tap(t, find.text(l.stateLoadMoreFailed));
      expect(f.cursors(), [null, token, token, token]);
      final reload = find.byKey(const Key('profile-posts-reload'));
      await tap(t, reload);
      expect(find.text(body(3)), findsOneWidget);
      await tap(t, reload);
      expect(f.cursors(), [null, token, token, token, null, null]);
      expect(find.text(body(3)), findsNothing);
      expect(find.text(body(2)), findsOneWidget);
      expect(
        f.h.backend.calls('GET', '/api/v1/users/fixture_author'),
        hasLength(1),
      );
      expect(
        f.h.backend.calls('GET', '/api/v1/graph/relationship/$target'),
        hasLength(1),
      );
      expect(f.h.backend.calls('GET', legacy), isEmpty);
    },
  );

  testWidgets(
    'duplicate/newer and impossible empty continuation remain unavailable not terminal',
    (t) async {
      final f = Fixture();
      var attempts = 0;
      f.h.backend.on('GET', timeline, (r) {
        if (r.url.queryParameters['cursor'] == null) {
          return page([row(3)], cursor: token);
        }
        expect(r.url.queryParameters['cursor'], token);
        return switch (++attempts) {
          1 => page([row(3)], cursor: next),
          2 => page([row(4)], cursor: next),
          3 => page([], cursor: next),
          _ => page([row(2)]),
        };
      });
      await f.open(t);
      final l = await english();
      await tap(t, find.byKey(const Key('profile-posts-load-more')));
      for (var n = 0; n < 3; n++) {
        expect(find.text(body(3)), findsOneWidget);
        expect(find.text(body(4)), findsNothing);
        expect(find.text(l.profileNothingToShow), findsNothing);
        await tap(t, find.text(l.stateLoadMoreFailed));
      }
      expect(f.cursors(), [null, token, token, token, token]);
      expect(find.text(body(2)), findsOneWidget);
    },
  );

  testWidgets(
    'definitive continuation denial retires Posts only and explicit Retry starts fresh',
    (t) async {
      final f = Fixture();
      var reads = 0;
      f.h.backend.on('GET', timeline, (r) {
        if (r.url.queryParameters['cursor'] != null) {
          return error(404, 'NOT_FOUND');
        }
        return ++reads == 1 ? page([row(3)], cursor: token) : page([row(2)]);
      });
      await f.open(t);
      final l = await english();
      await tap(t, find.byKey(const Key('profile-posts-load-more')));
      expect(find.text(body(3)), findsNothing);
      expect(find.text(l.profileNothingToShow), findsNothing);
      expect(find.text('Synthetic Profile'), findsWidgets);
      final retry = find.descendant(
        of: find.byKey(const Key('profile-posts-error')),
        matching: find.text(l.actionRetry),
      );
      await tap(t, retry);
      expect(f.cursors(), [null, token, null]);
      expect(find.text(body(2)), findsOneWidget);
      expect(
        f.h.backend.calls('GET', '/api/v1/users/fixture_author'),
        hasLength(1),
      );
      expect(f.h.backend.calls('GET', legacy), isEmpty);
    },
  );

  testWidgets(
    'late profile continuation after owner replacement never paints old rows or carries cursor',
    (t) async {
      final f = Fixture();
      final held = Completer<Object?>();
      var replaced = false;
      f.h.backend.on('GET', timeline, (r) {
        if (r.url.queryParameters['cursor'] != null) {
          return held.future;
        }
        return replaced ? page([row(1)]) : page([row(3)], cursor: token);
      });
      await f.open(t);
      final more = find.byKey(const Key('profile-posts-load-more'));
      await reveal(t, more);
      await t.pumpAndSettle();
      await t.tap(more);
      await t.pump();
      expect(f.cursors(), [null, token]);
      replaced = true;
      f.h.backend.on(
        'GET',
        '/api/v1/users/me',
        (_) => {...viewerProfile, 'userId': 'replacement-profile-owner'},
      );
      await f.h.services.session.adoptSession(
        const TokenPair(
          accessToken: 'replacement-fixture',
          refreshToken: 'replacement-refresh',
        ),
      );
      await t.pumpAndSettle();
      held.complete(page([row(2)]));
      await t.pumpAndSettle();
      expect(find.text(body(2)), findsNothing);
      expect(find.text(body(3)), findsNothing);
      expect(find.text(body(1)), findsOneWidget);
      expect(f.cursors(), [null, token, null]);
    },
  );

  testWidgets(
    'confirmed own post removal retires held append and preserves explicit same native cursor',
    (t) async {
      final f = Fixture();
      final held = Completer<Object?>();
      var attempts = 0;
      f.h.backend
        ..on('GET', own, (r) {
          final c = r.url.queryParameters['cursor'];
          if (c == null) {
            return page([row(3, author: 'u-me', isOwn: true)], cursor: token);
          }
          expect(c, token);
          return ++attempts == 1
              ? held.future
              : page([row(1, author: 'u-me', isOwn: true)]);
        })
        ..on(
          'DELETE',
          '/api/v1/posts/${id(103)}',
          (_) => http.Response('', 204),
        );
      await f.open(t, mine: true);
      final more = find.byKey(const Key('profile-posts-load-more'));
      await reveal(t, more);
      await t.pumpAndSettle();
      await t.tap(more);
      await t.pump();
      expect(f.cursors(own), [null, token]);
      final l = await english();
      final card = find.byKey(ValueKey(id(103)));
      await reveal(t, card, delta: -200);
      final menu = find.descendant(
        of: card,
        matching: find.byTooltip(l.postMoreOptions),
      );
      await reveal(t, menu, delta: -200);
      await t.pump(const Duration(milliseconds: 200));
      expect(menu.hitTestable(), findsOneWidget);
      await t.tap(menu);
      await t.pump();
      await t.pump(const Duration(milliseconds: 500));
      final delete = find.widgetWithText(ListTile, l.actionDelete);
      await t.ensureVisible(delete);
      await t.pump(const Duration(milliseconds: 200));
      expect(delete.hitTestable(), findsOneWidget);
      await t.tap(delete);
      await t.pump();
      await t.pump(const Duration(milliseconds: 500));
      final confirm = find.widgetWithText(TextButton, l.actionDelete);
      await t.tap(confirm);
      await t.pumpAndSettle();
      expect(
        f.h.backend.calls('DELETE', '/api/v1/posts/${id(103)}'),
        hasLength(1),
      );
      expect(find.text(body(3)), findsNothing);
      held.complete(page([row(2, author: 'u-me', isOwn: true)]));
      await t.pumpAndSettle();
      expect(find.text(body(2)), findsNothing);
      await tap(t, find.byKey(const Key('profile-posts-load-more')));
      expect(f.cursors(own), [null, token, token]);
      expect(find.text(body(1)), findsOneWidget);
    },
  );

  testWidgets(
    'Arabic small profile viewport continuation remains accessible and terminal truthful',
    (t) async {
      t.view.physicalSize = const Size(320, 480);
      t.view.devicePixelRatio = 1;
      addTearDown(t.view.resetPhysicalSize);
      addTearDown(t.view.resetDevicePixelRatio);
      final f = Fixture();
      await f.h.services.store.writeLocale('ar');
      f.h.backend.on(
        'GET',
        timeline,
        (r) => r.url.queryParameters['cursor'] == null
            ? page([row(3)], cursor: token)
            : page([]),
      );
      await f.open(t);
      final context = t.element(find.byType(ProfileScreen));
      expect(Directionality.of(context), TextDirection.rtl);
      final l = L10n.of(context);
      // The small screen initially lays out the tall profile header before
      // the inner Posts viewport. Scroll the actual nested header first.
      final postsList = find.byKey(const Key('profile-posts-list'));
      for (var i = 0; i < 4 && postsList.evaluate().isEmpty; i++) {
        await t.drag(find.byType(NestedScrollView), const Offset(0, -260));
        await t.pumpAndSettle();
      }
      expect(postsScroll(), findsOneWidget);
      final more = find.byKey(const Key('profile-posts-load-more'));
      await tap(t, more);
      expect(f.cursors(), [null, token]);
      expect(find.text(l.profileNothingToShow), findsNothing);
      expect(t.takeException(), isNull);
    },
  );

  test(
    'fully withheld Page operator and Java-valid visually blank Page name preserve exact native display projection',
    () async {
      final f = Fixture();
      await f.h.boot();
      final visible = {
        ...row(3, author: 'u-me', isOwn: true, byPage: true),
        'authorPage': {
          'pageId': id(999),
          'slug': 'synthetic-page',
          'name': '\u00a0\u2000',
          'verified': false,
        },
      };
      final withheld = {...row(2, author: 'u-me', isOwn: true, byPage: true)}
        ..remove('authorPage');
      f.h.backend.on(
        'GET',
        own,
        (_) => page([visible, withheld], cursor: token),
      );
      final result = await f.h.services.posts.byAuthorPagedExact(
        'u-me',
        viewerOwn: true,
        ownRoute: true,
      );
      expect(result.items.map((p) => p.id), [id(103), id(102)]);
      expect(result.items.first.authorPage?.name, '\u00a0\u2000');
      expect(result.items.first.bylineTitle, '@synthetic-page');
      expect(result.items.first.bylineRoute, '/pages/${id(999)}');
      expect(result.items.last.authorPage, isNull);
      expect(result.items.last.authorId, isEmpty);
      expect(result.items.last.authorHandle, isEmpty);
      expect(result.items.last.authorDisplayName, isEmpty);
      expect(result.items.last.bylineTitle, 'Someone');
      expect(result.items.last.bylineRoute, isNull);
      expect(result.items.last.isOwn, isTrue);
      expect(result.nextCursor, token);
      expect(f.h.backend.calls('GET', timeline), isEmpty);
      expect(f.h.backend.calls('GET', '/api/v1/posts/by/u-me'), isEmpty);
    },
  );

  testWidgets(
    'registered own Page byline uses visible slug fallback and unavailable Page row stays neutral',
    (t) async {
      final f = Fixture();
      final visible = {
        ...row(3, author: 'u-me', isOwn: true, byPage: true),
        'authorPage': {
          'pageId': id(999),
          'slug': 'synthetic-page',
          'name': '\u00a0\u2000',
          'verified': false,
        },
      };
      final withheld = {...row(2, author: 'u-me', isOwn: true, byPage: true)}
        ..remove('authorPage');
      f.h.backend.on(
        'GET',
        own,
        (r) => r.url.queryParameters['cursor'] == null
            ? page([visible], cursor: token)
            : page([withheld]),
      );
      await f.open(t, mine: true);
      final visibleCard = find.byKey(ValueKey(id(103)));
      expect(
        find.descendant(
          of: visibleCard,
          matching: find.text('@synthetic-page'),
        ),
        findsOneWidget,
      );
      expect(
        t.widget<PostCard>(visibleCard).post.bylineRoute,
        '/pages/${id(999)}',
      );
      await tap(t, find.byKey(const Key('profile-posts-load-more')));
      final withheldCard = find.byKey(ValueKey(id(102)));
      await reveal(t, withheldCard);
      expect(
        find.descendant(of: withheldCard, matching: find.text('Someone')),
        findsOneWidget,
      );
      final post = t.widget<PostCard>(withheldCard).post;
      expect(post.bylineRoute, isNull);
      expect(post.authorPage, isNull);
      expect(post.authorId, isEmpty);
      expect(post.authorHandle, isEmpty);
      expect(post.authorDisplayName, isEmpty);
      expect(f.cursors(own), [null, token]);
      expect(f.h.backend.calls('GET', '/api/v1/posts/by/u-me/page'), isEmpty);
    },
  );
}
