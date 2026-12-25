import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/core/api_exception.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/notifications/notifications_screen.dart';

import 'support/harness.dart';

const messages = '/api/v1/conversations/unread-count';
const activity = '/api/v1/notifications/unread-count';
const allRead = '/api/v1/notifications/read-all';
const page = '/api/v1/notifications/page';
const notificationId = '00000000-0000-4000-8000-000000000901';

TestHarness fixture() {
  final h = TestHarness();
  h.backend
    ..on('GET', messages, (_) => {'conversations': 4})
    ..on('GET', activity, (_) => {'unread': 6});
  return h;
}

Map<String, Object?> notification({bool read = false}) => {
  'id': notificationId,
  'category': 'SECURITY_ALERT',
  'targetType': 'UNKNOWN',
  'read': read,
  'createdAt': '2026-12-01T00:00:00Z',
};

void main() {
  test(
    'only exact native conversation zero clears same-owner known badge',
    () async {
      final h = fixture();
      addTearDown(h.services.dispose);
      await h.boot();
      final badges = h.services.badges;
      await badges.refresh();
      expect(badges.unreadMessages, 4);
      for (final reply in <Object>[
        {'count': 0},
        {'conversations': 0.0},
        {'conversations': '0'},
        {'conversations': -1},
        {'conversations': 9007199254740992},
        <String, Object?>{},
        FakeBackend.json({'conversations': 0}, 503),
        FakeBackend.json({'conversations': 0}, 206),
        FakeBackend.json({'conversations': 0}, 401),
        http.Response(
          '{"conversations":0}',
          200,
          headers: {'content-type': 'text/plain'},
        ),
        http.Response(
          '{"conversations":0}',
          200,
          headers: {
            'content-type': 'application/json',
            'content-range': 'bytes 0-10/20',
          },
        ),
      ]) {
        h.backend.on('GET', messages, (_) => reply);
        await badges.refresh();
        expect(badges.unreadMessages, 4);
      }
      h.backend.on(
        'GET',
        messages,
        (_) => throw http.ClientException('Synthetic network failure'),
      );
      await badges.refresh();
      expect(badges.unreadMessages, 4);
      h.backend.on('GET', messages, (_) => {'conversations': 0});
      await badges.refresh();
      expect(badges.unreadMessages, 0);
      expect(badges.unreadActivity, 6);
      expect(
        h.backend.calls('GET', messages).every((r) => !r.followRedirects),
        isTrue,
      );
    },
  );

  test(
    'new credentials immediately hide old badges before replacement profile resolves, no old poll adoption',
    () async {
      final h = fixture();
      addTearDown(h.services.dispose);
      await h.boot();
      final badges = h.services.badges;
      await badges.refresh();
      final held = Completer<Object?>();
      final started = Completer<void>();
      h.backend.on('GET', messages, (_) {
        started.complete();
        return held.future;
      });
      final old = badges.refresh();
      await started.future;
      final profileHeld = Completer<Object?>();
      final profileStarted = Completer<void>();
      h.backend.on('GET', '/api/v1/users/me', (_) {
        profileStarted.complete();
        return profileHeld.future;
      });
      final adopted = h.services.session.adoptSession(
        const TokenPair(
          accessToken: 'new-badge-fixture',
          refreshToken: 'new-badge-refresh',
        ),
      );
      await profileStarted.future;
      expect(badges.unreadMessages, 0);
      expect(badges.unreadActivity, 0);
      final reads = h.backend.calls('GET', messages).length;
      await badges.refresh();
      expect(
        h.backend.calls('GET', messages),
        hasLength(reads),
        reason: 'unknown actor cannot poll private count',
      );
      profileHeld.complete({
        ...viewerProfile,
        'userId': 'replacement-badge-owner',
      });
      await adopted;
      h.backend
        ..on('GET', messages, (_) => {'conversations': 1})
        ..on('GET', activity, (_) => {'unread': 2});
      await badges.refresh();
      held.complete({'conversations': 99});
      await old;
      expect(badges.unreadMessages, 1);
      expect(badges.unreadActivity, 2);
    },
  );

  test(
    'exact mark-all receipt fences any older count poll and refreshes actual new arrivals',
    () async {
      final h = fixture();
      addTearDown(h.services.dispose);
      await h.boot();
      final badges = h.services.badges;
      await badges.refresh();
      final held = Completer<Object?>();
      final started = Completer<void>();
      h.backend.on('GET', activity, (_) {
        started.complete();
        return held.future;
      });
      final old = badges.refresh();
      await started.future;
      h.backend.on('POST', allRead, (_) => {'marked': 6});
      expect(await h.services.notifications.markAllRead(), 6);
      badges.clearActivity();
      expect(badges.unreadActivity, 0);
      h.backend.on('GET', activity, (_) => {'unread': 1});
      await badges.refresh();
      held.complete({'unread': 6});
      await old;
      expect(badges.unreadActivity, 1);
      expect(badges.unreadMessages, 4);
    },
  );

  test(
    'notification read mutations require real exact native marked count or no-content receipt',
    () async {
      final h = fixture();
      addTearDown(h.services.dispose);
      await h.boot();
      for (final response in [
        FakeBackend.json(null, 204),
        FakeBackend.json({'marked': 2}, 202),
        {'marked': -1},
        {'marked': 1.5},
        <String, Object?>{},
      ]) {
        h.backend.on('POST', allRead, (_) => response);
        await expectLater(
          h.services.notifications.markAllRead(),
          throwsA(isA<ApiException>()),
        );
      }
      h.backend.on('POST', allRead, (_) => {'marked': 2});
      expect(await h.services.notifications.markAllRead(), 2);
      const one = '/api/v1/notifications/$notificationId/read';
      h.backend.on('POST', one, (_) => FakeBackend.json(null, 200));
      await expectLater(
        h.services.notifications.markRead(notificationId),
        throwsA(isA<ApiException>()),
      );
      h.backend.on('POST', one, (_) => FakeBackend.json(null, 204));
      await h.services.notifications.markRead(notificationId);
    },
  );

  testWidgets(
    'rejected mark-all never clears badge or fabricates read rows, exact receipt refreshes count',
    (tester) async {
      final h = fixture();
      var marked = false;
      h.backend.on(
        'GET',
        page,
        (_) => {
          'items': [notification(read: marked)],
          'nextCursor': null,
          'totalCount': null,
        },
      );
      h.backend.on(
        'POST',
        allRead,
        (_) => FakeBackend.json({'marked': 1}, 202),
      );
      await h.boot();
      await h.services.badges.refresh();
      await pumpScreen(tester, h, const NotificationsScreen());
      await tester.pumpAndSettle();
      final words = await english();
      expect(find.text(words.notificationsMarkAllRead), findsOneWidget);
      await tester.tap(find.text(words.notificationsMarkAllRead));
      await tester.pumpAndSettle();
      expect(h.services.badges.unreadActivity, 6);
      expect(find.text(words.notificationsMarkAllRead), findsOneWidget);
      h.backend.on('POST', allRead, (_) {
        marked = true;
        return {'marked': 1};
      });
      h.backend.on('GET', activity, (_) => {'unread': 2});
      await tester.tap(find.text(words.notificationsMarkAllRead));
      await tester.pumpAndSettle();
      expect(
        h.services.badges.unreadActivity,
        2,
        reason: 'exact post-action count includes later arrivals',
      );
      expect(find.text(words.notificationsMarkAllRead), findsNothing);
    },
  );
}
