import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:nexora_mobile/src/features/communities/community_detail_screen.dart';
import 'package:nexora_mobile/src/features/home/home_shell.dart';
import 'package:nexora_mobile/src/l10n/generated/app_localizations.dart';

import 'community_shell_report_receipt_test.dart' as detail;
import 'support/harness.dart';

const id = detail.id;
const path = '/api/v1/communities/$id';
const legacy = '/api/v1/posts/community/$id';
const timeline = '$legacy/page';
const token = 'opaque+/=%?Ω';
const next = 'next+opaque/signed=';
String postId(int n) =>
    '00000000-0000-4000-8000-${n.toString().padLeft(12, '0')}';
String name(int n) => 'Synthetic post $n';
Map<String, Object?> row(
  int n, {
  String target = id,
  String date = '2026-12-01T00:00:00.123456Z',
}) => {
  ...detail.post(target: target),
  'id': postId(n),
  'body': name(n),
  'createdAt': date,
};
Map<String, Object?> page(List<Object?> rows, {String? cursor}) => {
  'items': rows,
  'nextCursor': cursor,
  'totalCount': null,
  'empty': rows.isEmpty,
};
Object error(int status, String code) => FakeBackend.json({
  'error': {'code': code, 'message': 'Synthetic timeline error'},
}, status);

class Fixture {
  Fixture({Map<String, Object?>? shell}) {
    addTearDown(h.services.dispose);
    h.backend
      ..on('GET', path, (_) => shell ?? detail.shell())
      ..on('GET', '$path/rules', (_) => <Object>[])
      ..on('GET', '$path/pins', (_) => <Object>[])
      ..on('GET', '$path/announcements', (_) => <Object>[])
      ..on('GET', '$path/events', (_) => <Object>[])
      ..on('GET', legacy, (_) => <Object>[])
      ..on('GET', timeline, (_) => page([]));
  }
  final h = TestHarness();
  Future<void> open(WidgetTester t, {bool settle = true}) async {
    await bootApp(t, h);
    await t.pumpAndSettle();
    GoRouter.of(t.element(find.byType(HomeShell))).push('/c/$id');
    await t.pump();
    await t.pump(const Duration(milliseconds: 400));
    if (settle) await t.pumpAndSettle();
    expect(find.byType(CommunityDetailScreen), findsOneWidget);
  }

  List<String?> get cursors => h.backend
      .calls('GET', timeline)
      .map((r) => r.url.queryParameters['cursor'])
      .toList();
}

Future<void> tap(WidgetTester t, Finder f) async {
  if (f.evaluate().isEmpty) {
    await t.scrollUntilVisible(
      f,
      200,
      scrollable: find.byType(Scrollable).first,
    );
  }
  await t.ensureVisible(f);
  await t.pumpAndSettle();
  expect(f.hitTestable(), findsOneWidget);
  await t.tap(f);
  await t.pumpAndSettle();
}

void main() {
  testWidgets(
    'registered community detail uses signed opaque continuation without legacy fallback',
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
      expect(f.cursors, [null]);
      expect(f.h.backend.calls('GET', legacy), isEmpty);
      await tap(t, find.byKey(const Key('community-posts-load-more')));
      expect(f.cursors, [null, token]);
      await t.scrollUntilVisible(
        find.text(name(2)),
        200,
        scrollable: find.byType(Scrollable).first,
      );
      expect(find.text(name(2)), findsOneWidget);
      expect(f.h.backend.calls('GET', legacy), isEmpty);
    },
  );

  test(
    'exact native visible anchor, envelope, timestamp order and current community only',
    () async {
      final f = Fixture();
      await f.h.boot();
      final valid = page([row(3), row(2)], cursor: token);
      final invalid = <Object>[
        [row(3)],
        {...valid}..remove('nextCursor'),
        {...valid}..remove('totalCount'),
        {...valid}..remove('empty'),
        {...valid, 'totalCount': 2},
        {...valid, 'empty': true},
        {...valid, 'nextCursor': ' '},
        {...valid, 'nextCursor': 3},
        page([], cursor: token),
        page([row(3), row(3)]),
        page([row(2), row(3)]),
        page([row(3, target: detail.otherId)]),
        page([
          {...row(3), 'state': 'PENDING_APPROVAL', 'pendingApproval': true},
        ]),
        page([row(3, date: '2026-02-30T00:00:00Z')]),
        page([row(3, date: '2026-12-01T00:00:00.1234567Z')]),
        page([for (var n = 21; n > 0; n--) row(n)]),
      ];
      for (final raw in invalid) {
        f.h.backend.on('GET', timeline, (_) => raw);
        await expectLater(
          f.h.services.posts.inCommunityPagedExact(id),
          throwsFormatException,
        );
      }
      f.h.backend.on('GET', timeline, (_) => valid);
      final result = await f.h.services.posts.inCommunityPagedExact(id);
      expect(result.items.map((p) => p.id), [postId(3), postId(2)]);
      expect(result.nextCursor, token);
      await expectLater(
        f.h.services.posts.inCommunityPagedExact(id, cursor: token),
        throwsFormatException,
      );
      expect(f.h.backend.calls('GET', legacy), isEmpty);
    },
  );

  testWidgets(
    'pinned-only first native page retains next cursor without duplicate display or false empty',
    (t) async {
      final f = Fixture();
      f.h.backend
        ..on('GET', '$path/pins', (_) => [row(3)])
        ..on(
          'GET',
          timeline,
          (r) => r.url.queryParameters['cursor'] == null
              ? page([row(3)], cursor: token)
              : page([row(2)]),
        );
      await f.open(t);
      final l = await english();
      await tap(t, find.byKey(const Key('community-posts-load-more')));
      expect(f.cursors, [null, token]);
      expect(find.byKey(ValueKey('community-post-${postId(3)}')), findsNothing);
      expect(find.text(l.communityDetailEmptyWindow), findsNothing);
      expect(
        find.byKey(ValueKey('community-post-${postId(2)}')),
        findsOneWidget,
      );
      expect(f.h.backend.calls('GET', '$path/pins'), hasLength(1));
      expect(f.h.backend.calls('GET', legacy), isEmpty);
    },
  );

  testWidgets(
    'transient continuation retries same token and invalid restart preserves known rows after failed fresh read',
    (t) async {
      final f = Fixture();
      var first = 0, attempts = 0;
      f.h.backend.on('GET', timeline, (r) {
        final c = r.url.queryParameters['cursor'];
        if (c == null) {
          return switch (++first) {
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
      await tap(t, find.byKey(const Key('community-posts-load-more')));
      await tap(t, find.text(l.stateLoadMoreFailed));
      await tap(t, find.text(l.stateLoadMoreFailed));
      expect(f.cursors, [null, token, token, token]);
      final reload = find.byKey(const Key('community-posts-reload'));
      await tap(t, reload);
      expect(
        find.byKey(ValueKey('community-post-${postId(3)}')),
        findsOneWidget,
      );
      await tap(t, reload);
      expect(f.cursors, [null, token, token, token, null, null]);
      expect(find.byKey(ValueKey('community-post-${postId(3)}')), findsNothing);
      expect(
        find.byKey(ValueKey('community-post-${postId(2)}')),
        findsOneWidget,
      );
      expect(f.h.backend.calls('GET', '$path/pins'), hasLength(1));
      expect(f.h.backend.calls('GET', legacy), isEmpty);
    },
  );

  testWidgets(
    'contradictory continuation duplicates newer rows or empty anchor are unavailable not terminal',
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
      await tap(t, find.byKey(const Key('community-posts-load-more')));
      for (var n = 0; n < 3; n++) {
        expect(
          find.byKey(ValueKey('community-post-${postId(3)}')),
          findsOneWidget,
        );
        expect(
          find.byKey(ValueKey('community-post-${postId(4)}')),
          findsNothing,
        );
        expect(find.text(l.communityDetailEmptyWindow), findsNothing);
        await tap(t, find.text(l.stateLoadMoreFailed));
      }
      expect(f.cursors, [null, token, token, token, token]);
      expect(
        find.byKey(ValueKey('community-post-${postId(2)}')),
        findsOneWidget,
      );
    },
  );

  testWidgets(
    'definitive continuation denial retires current shell and rows, no fallback or later dependent read',
    (t) async {
      final f = Fixture(
        shell: detail.shell(
          visibility: 'PRIVATE',
          role: 'MEMBER',
          name: 'Old private shell',
        ),
      );
      f.h.backend
        ..on(
          'GET',
          timeline,
          (r) => r.url.queryParameters['cursor'] == null
              ? page([row(3)], cursor: token)
              : error(404, 'NOT_FOUND'),
        )
        ..on('GET', '$path/pins', (_) => [row(3)]);
      await f.open(t);
      await tap(t, find.byKey(const Key('community-posts-load-more')));
      expect(find.text('Old private shell'), findsNothing);
      expect(find.text(name(3)), findsNothing);
      expect(f.cursors, [null, token]);
      expect(f.h.backend.calls('GET', '$path/pins'), hasLength(1));
      expect(f.h.backend.calls('GET', '$path/announcements'), hasLength(1));
      expect(f.h.backend.calls('GET', legacy), isEmpty);
    },
  );

  testWidgets('non-readable current shell never requests the signed timeline', (
    t,
  ) async {
    final f = Fixture(
      shell: detail.shell(visibility: 'RESTRICTED', canRead: false),
    );
    await f.open(t);
    expect(f.cursors, isEmpty);
    expect(f.h.backend.calls('GET', legacy), isEmpty);
    expect(f.h.backend.calls('GET', '$path/pins'), isEmpty);
  });

  testWidgets(
    'late signed continuation cannot adopt after current owner retires',
    (t) async {
      final f = Fixture(
        shell: detail.shell(
          visibility: 'PRIVATE',
          role: 'MEMBER',
          name: 'Old private shell',
        ),
      );
      final held = Completer<Object?>();
      f.h.backend.on(
        'GET',
        timeline,
        (r) => r.url.queryParameters['cursor'] == null
            ? page([row(3)], cursor: token)
            : held.future,
      );
      await f.open(t);
      final more = find.byKey(const Key('community-posts-load-more'));
      if (more.evaluate().isEmpty) {
        await t.scrollUntilVisible(
          more,
          200,
          scrollable: find.byType(Scrollable).first,
        );
      }
      await t.ensureVisible(more);
      await t.pumpAndSettle();
      await t.tap(more);
      await t.pump();
      expect(f.cursors, [null, token]);
      await detail.switchOwner(f.h);
      await t.pumpAndSettle();
      held.complete(page([row(2)]));
      await t.pumpAndSettle();
      expect(find.text(name(2)), findsNothing);
      expect(find.text(name(3)), findsNothing);
      expect(find.text('Old private shell'), findsNothing);
      expect(f.cursors, [null, token]);
    },
  );

  testWidgets(
    'explicit pin readback starts a new signed chain; late prior continuation never paints',
    (t) async {
      final f = Fixture(shell: detail.shell(role: 'MODERATOR'));
      final held = Completer<Object?>();
      var pinned = false;
      f.h.backend
        ..on('GET', timeline, (r) {
          final c = r.url.queryParameters['cursor'];
          if (c == token) return held.future;
          if (c == next) return page([row(1)]);
          return page([row(3)], cursor: pinned ? next : token);
        })
        ..on('GET', '$path/pins', (_) => pinned ? [row(3)] : [])
        ..on('PUT', '$path/pins/${postId(3)}', (_) {
          pinned = true;
          return [row(3)];
        });
      await f.open(t);
      final more = find.byKey(const Key('community-posts-load-more'));
      if (more.evaluate().isEmpty) {
        await t.scrollUntilVisible(
          more,
          200,
          scrollable: find.byType(Scrollable).first,
        );
      }
      await t.ensureVisible(more);
      await t.pumpAndSettle();
      await t.tap(more);
      await t.pump();
      expect(f.cursors, [null, token]);
      final l = await english();
      final card = find.byKey(ValueKey('community-post-${postId(3)}'));
      final menu = find.descendant(
        of: card,
        matching: find.byTooltip(l.postMoreOptions),
      );
      await t.ensureVisible(menu);
      await t.pump(const Duration(milliseconds: 200));
      expect(menu.hitTestable(), findsOneWidget);
      await t.tap(menu);
      await t.pump();
      await t.pump(const Duration(milliseconds: 500));
      final pin = find.byKey(ValueKey('community-pin-${postId(3)}'));
      expect(pin, findsOneWidget);
      await t.tap(pin);
      await t.pumpAndSettle();
      expect(f.h.backend.calls('PUT', '$path/pins/${postId(3)}'), hasLength(1));
      expect(f.cursors, [null, token, null]);
      held.complete(page([row(2)]));
      await t.pumpAndSettle();
      expect(find.text(name(2)), findsNothing);
      await tap(t, find.byKey(const Key('community-posts-load-more')));
      expect(f.cursors, [null, token, null, next]);
      expect(
        find.byKey(ValueKey('community-post-${postId(1)}')),
        findsOneWidget,
      );
      expect(f.h.backend.calls('GET', legacy), isEmpty);
    },
  );

  testWidgets(
    'Arabic small viewport pinned-only visible anchor continuation stays actionable',
    (t) async {
      t.view.physicalSize = const Size(320, 480);
      t.view.devicePixelRatio = 1;
      addTearDown(t.view.resetPhysicalSize);
      addTearDown(t.view.resetDevicePixelRatio);
      final f = Fixture();
      await f.h.services.store.writeLocale('ar');
      f.h.backend
        ..on('GET', '$path/pins', (_) => [row(3)])
        ..on(
          'GET',
          timeline,
          (r) => r.url.queryParameters['cursor'] == null
              ? page([row(3)], cursor: token)
              : page([]),
        );
      await f.open(t);
      final context = t.element(find.byType(CommunityDetailScreen));
      final l = L10n.of(context);
      expect(Directionality.of(context), TextDirection.rtl);
      await tap(t, find.byKey(const Key('community-posts-load-more')));
      expect(f.cursors, [null, token]);
      expect(find.text(l.communityDetailEmptyWindow), findsNothing);
      expect(find.byKey(const Key('community-posts-load-more')), findsNothing);
      expect(t.takeException(), isNull);
    },
  );

  testWidgets(
    'failed initial timeline has explicit section-only first-page retry and no false empty',
    (t) async {
      final f = Fixture();
      var reads = 0;
      f.h.backend.on(
        'GET',
        timeline,
        (_) => ++reads == 1
            ? error(503, 'DEPENDENCY_UNAVAILABLE')
            : page([row(3)], cursor: token),
      );
      await f.open(t);
      final l = await english();
      expect(find.text(l.communityDetailEmptyWindow), findsNothing);
      await tap(t, find.byKey(const Key('community-posts-retry')));
      expect(f.cursors, [null, null]);
      expect(
        find.byKey(ValueKey('community-post-${postId(3)}')),
        findsOneWidget,
      );
      expect(f.h.backend.calls('GET', '$path/pins'), hasLength(1));
      expect(f.h.backend.calls('GET', '$path/rules'), hasLength(1));
      expect(f.h.backend.calls('GET', legacy), isEmpty);
    },
  );

  testWidgets(
    'acknowledged moderator removal retires held append, preserves explicit current retry token',
    (t) async {
      final f = Fixture(shell: detail.shell(role: 'MODERATOR'));
      final held = Completer<Object?>();
      var attempts = 0;
      f.h.backend
        ..on('GET', timeline, (r) {
          final c = r.url.queryParameters['cursor'];
          if (c == null) return page([row(3)], cursor: token);
          expect(c, token);
          return ++attempts == 1 ? held.future : page([row(1)]);
        })
        ..on(
          'DELETE',
          '$path/posts/${postId(3)}',
          (_) => FakeBackend.json(null, 204),
        );
      await f.open(t);
      final more = find.byKey(const Key('community-posts-load-more'));
      if (more.evaluate().isEmpty) {
        await t.scrollUntilVisible(
          more,
          200,
          scrollable: find.byType(Scrollable).first,
        );
      }
      await t.ensureVisible(more);
      await t.pumpAndSettle();
      await t.tap(more);
      await t.pump();
      expect(f.cursors, [null, token]);
      final l = await english();
      final card = find.byKey(ValueKey('community-post-${postId(3)}'));
      final menu = find.descendant(
        of: card,
        matching: find.byTooltip(l.postMoreOptions),
      );
      await t.ensureVisible(menu);
      await t.pump(const Duration(milliseconds: 200));
      expect(menu.hitTestable(), findsOneWidget);
      await t.tap(menu);
      await t.pump();
      await t.pump(const Duration(milliseconds: 500));
      await t.tap(find.byKey(ValueKey('community-remove-${postId(3)}')));
      await t.pump();
      await t.pump(const Duration(milliseconds: 500));
      await t.tap(find.byKey(const Key('community-remove-reason-SPAM')));
      await t.pump(const Duration(milliseconds: 100));
      final submit = find.byKey(const Key('community-remove-submit'));
      await t.ensureVisible(submit);
      await t.pump(const Duration(milliseconds: 100));
      await t.tap(submit);
      await t.pumpAndSettle();
      expect(
        f.h.backend.calls('DELETE', '$path/posts/${postId(3)}'),
        hasLength(1),
      );
      expect(find.byKey(ValueKey('community-post-${postId(3)}')), findsNothing);
      held.complete(page([row(2)]));
      await t.pumpAndSettle();
      expect(find.byKey(ValueKey('community-post-${postId(2)}')), findsNothing);
      await tap(t, find.byKey(const Key('community-posts-load-more')));
      expect(f.cursors, [null, token, token]);
      expect(
        find.byKey(ValueKey('community-post-${postId(1)}')),
        findsOneWidget,
      );
      expect(f.h.backend.calls('GET', legacy), isEmpty);
    },
  );
}
