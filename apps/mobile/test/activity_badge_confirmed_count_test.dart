import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/core/token_store.dart';

import 'support/harness.dart';

const _activity = '/api/v1/notifications/unread-count';
const _messages = '/api/v1/conversations/unread-count';

void main() {
  test('only an exact native zero clears a confirmed Activity count', () async {
    final h = TestHarness();
    final backend = h.backend;
    backend.on('GET', _messages, (_) => {'conversations': 2});
    backend.on('GET', _activity, (_) => {'unread': 6});
    await h.boot();
    final badges = h.services.badges;
    await badges.refresh();
    expect(badges.unreadActivity, 6);
    expect(badges.unreadMessages, 2);

    for (final reply in <Object>[
      FakeBackend.json({'unread': 0}, 401),
      FakeBackend.json({'unread': 0}, 503),
      FakeBackend.json({'unread': 0}, 206),
      FakeBackend.json({'unread': 0}, 307),
      {'count': 0},
      {'unread': '0'},
      {'unread': 0.0},
      {'unread': -1},
      {'unread': 9007199254740992},
      <String, Object>{},
      http.Response('{"unread":0}', 200, headers: {'content-type': 'text/plain'}),
      http.Response('{"unread":0}', 200, headers: {
        'content-type': 'application/json',
        'content-range': 'bytes 0-11/20',
      }),
      http.Response('{"unread":', 200, headers: {'content-type': 'application/json'}),
    ]) {
      backend.on('GET', _activity, (_) => reply);
      final attempts = backend.calls('GET', _activity).length;
      await badges.refresh();
      expect(badges.unreadActivity, 6, reason: 'Unconfirmed Activity count');
      expect(backend.calls('GET', _activity), hasLength(attempts + 1));
    }
    backend.on('GET', _activity, (_) => throw http.ClientException('synthetic transport outage'));
    await badges.refresh();
    expect(badges.unreadActivity, 6);

    backend.on('GET', _activity, (_) => {'unread': 0});
    await badges.refresh();
    expect(badges.unreadActivity, 0);
    expect(badges.unreadMessages, 2);
    expect(backend.calls('GET', _activity).every((r) => !r.followRedirects), isTrue);
    expect(backend.calls('POST', '/api/v1/auth/refresh'), isEmpty);
    expect(backend.requests.where((r) => r.url.path.startsWith(
      '/api/v1/notifications',
    ) && r.method != 'GET'), isEmpty);
  });

  test('a mounted account replacement retires the old badge and its outstanding poll', () async {
    final h = TestHarness();
    final backend = h.backend;
    backend.on('GET', _activity, (_) => {'unread': 6});
    backend.on('GET', _messages, (_) => {'conversations': 2});
    await h.boot();
    final badges = h.services.badges;
    await badges.refresh();
    expect(badges.unreadActivity, 6);

    final oldStarted = Completer<void>();
    final oldResponse = Completer<Map<String, int>>();
    backend.on('GET', _messages, (_) {
      oldStarted.complete();
      return oldResponse.future;
    });
    backend.on('GET', _activity, (_) => {'unread': 17});
    final oldPoll = badges.refresh();
    await oldStarted.future;
    expect(identical(oldPoll, badges.refresh()), isTrue);

    backend.on('GET', '/api/v1/users/me', (_) => {...viewerProfile, 'userId': 'u-second'});
    await h.services.session.adoptSession(
      const TokenPair(accessToken: 'other-account', refreshToken: 'other-refresh'),
    );
    expect(badges.unreadActivity, 0);
    expect(badges.unreadMessages, 0);

    backend.on('GET', _activity, (_) => {'unread': 3});
    backend.on('GET', _messages, (_) => {'conversations': 1});
    final newPoll = badges.refresh();
    expect(identical(oldPoll, newPoll), isFalse);
    await newPoll;
    expect(badges.unreadActivity, 3);
    expect(badges.unreadMessages, 1);

    oldResponse.complete({'conversations': 99});
    await oldPoll;
    expect(badges.unreadActivity, 3);
    expect(badges.unreadMessages, 1);
  });
}
