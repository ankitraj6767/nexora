import 'dart:async';
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:nexora_mobile/src/core/api_client.dart';
import 'package:nexora_mobile/src/core/realtime_client.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:web_socket_channel/web_socket_channel.dart';

import 'support/fake_storage.dart';

/// Tests for the realtime client's protocol handling.
///
/// The property worth the most here is **resubscription after reconnect**. A socket that reconnects without
/// re-declaring its channels looks perfectly healthy and delivers nothing — it is the single most common
/// realtime bug, and it is invisible in manual testing because the first connection always works.
void main() {
  late NexoraApiClient api;

  setUp(() async {
    api = NexoraApiClient(
      tokenStore: TokenStore(inMemorySecureStorage({
        'nx_access_token': 'access-token',
        'nx_refresh_token': 'refresh-token',
      })),
      httpClient: MockClient((request) async => http.Response('{}', 200)),
    );
    await api.restore();
  });

  test('sends AUTH first and reports ready only after READY', () async {
    final socket = _FakeChannel();
    final client = RealtimeClient(api: api, connect: (_) => socket);

    client.start();
    await pumpEventQueue();

    expect(socket.sentFrames.single['t'], 'AUTH');
    expect(socket.sentFrames.single['token'], 'access-token');
    expect(client.isReady, isFalse, reason: 'not ready until the server says so');

    socket.emitFrame({'t': 'READY', 'd': {'serverTime': DateTime.now().toUtc().toIso8601String()}});
    await pumpEventQueue();

    expect(client.isReady, isTrue);
    expect(client.status.value, RealtimeStatus.ready);

    await client.dispose();
  });

  test('queues frames sent before READY and replays them in order', () async {
    final socket = _FakeChannel();
    final client = RealtimeClient(api: api, connect: (_) => socket);

    client.start();
    await pumpEventQueue();

    // The gateway closes the socket with 4401 for anything that arrives before the handshake completes, so
    // these must be held rather than raced.
    client.sendMessage(conversationId: 'c1', body: 'first', clientId: 'k1');
    client.sendMessage(conversationId: 'c1', body: 'second', clientId: 'k2');
    await pumpEventQueue();

    expect(socket.sentFrames.map((frame) => frame['t']), ['AUTH']);

    socket.emitFrame({'t': 'READY'});
    await pumpEventQueue();

    final sends = socket.sentFrames.where((frame) => frame['t'] == 'MSG_SEND').toList();
    expect(sends.length, 2);
    expect(sends[0]['clientId'], 'k1');
    expect(sends[1]['clientId'], 'k2');

    await client.dispose();
  });

  test('re-subscribes every desired channel after a reconnect', () async {
    final sockets = <_FakeChannel>[];
    final client = RealtimeClient(
      api: api,
      connect: (_) {
        final socket = _FakeChannel();
        sockets.add(socket);
        return socket;
      },
    );

    client.start();
    await pumpEventQueue();
    sockets.first.emitFrame({'t': 'READY'});
    await pumpEventQueue();

    client.subscribe(RealtimeClient.conversationChannel('c1'));
    client.subscribe(RealtimeClient.userChannel('u1'));
    await pumpEventQueue();

    expect(
      sockets.first.sentFrames.where((f) => f['t'] == 'SUB').map((f) => f['ch']),
      ['conversation:c1', 'user:u1'],
    );

    // The socket drops. 1006 is an abnormal close, which is the retryable case.
    sockets.first.close(1006);
    await pumpEventQueue();

    // Backoff is 500ms for the first attempt plus jitter under 500ms.
    await Future<void>.delayed(const Duration(milliseconds: 1200));
    expect(sockets.length, 2, reason: 'it must reconnect');

    sockets.last.emitFrame({'t': 'READY'});
    await pumpEventQueue();

    expect(
      sockets.last.sentFrames.where((f) => f['t'] == 'SUB').map((f) => f['ch']).toSet(),
      {'conversation:c1', 'user:u1'},
      reason: 'a reconnected socket with no subscriptions delivers nothing',
    );

    await client.dispose();
  });

  test('does not reconnect after 4401, because the token is the problem', () async {
    final sockets = <_FakeChannel>[];
    final client = RealtimeClient(
      api: api,
      connect: (_) {
        final socket = _FakeChannel();
        sockets.add(socket);
        return socket;
      },
    );

    client.start();
    await pumpEventQueue();
    sockets.first.close(4401);
    await pumpEventQueue();
    await Future<void>.delayed(const Duration(milliseconds: 1200));

    // Reconnecting with the same refused token would spin forever. The HTTP client owns token renewal.
    expect(sockets.length, 1);
    expect(client.status.value, RealtimeStatus.closed);

    await client.dispose();
  });

  test('unsubscribing removes the channel from the desired set', () async {
    final sockets = <_FakeChannel>[];
    final client = RealtimeClient(
      api: api,
      connect: (_) {
        final socket = _FakeChannel();
        sockets.add(socket);
        return socket;
      },
    );

    client.start();
    await pumpEventQueue();
    sockets.first.emitFrame({'t': 'READY'});
    await pumpEventQueue();

    client.subscribe(RealtimeClient.conversationChannel('c1'));
    client.unsubscribe(RealtimeClient.conversationChannel('c1'));
    await pumpEventQueue();

    sockets.first.close(1006);
    await Future<void>.delayed(const Duration(milliseconds: 1200));
    sockets.last.emitFrame({'t': 'READY'});
    await pumpEventQueue();

    expect(sockets.last.sentFrames.where((f) => f['t'] == 'SUB'), isEmpty);

    await client.dispose();
  });

  test('forwards data frames and errors, and swallows PONG', () async {
    final socket = _FakeChannel();
    final client = RealtimeClient(api: api, connect: (_) => socket);
    final received = <RealtimeFrame>[];
    client.frames.listen(received.add);

    client.start();
    await pumpEventQueue();
    socket.emitFrame({'t': 'READY'});
    socket.emitFrame({'t': 'PONG'});
    socket.emitFrame({'t': 'MSG', 'ch': 'conversation:c1', 'd': {'id': 'm1', 'body': 'hi'}});
    socket.emitFrame({'t': 'ERROR', 'code': 'RATE_LIMITED', 'message': 'Slow down.'});
    socket.emitRaw('not json at all');
    await pumpEventQueue();

    // READY and PONG are protocol bookkeeping and must not reach a screen; an unparseable frame is
    // dropped rather than throwing inside the stream.
    expect(received.map((frame) => frame.type), ['MSG', 'ERROR']);
    expect(received.first.data?['body'], 'hi');
    expect(received.last.code, 'RATE_LIMITED');

    await client.dispose();
  });

  test('computes clock skew from the READY frame', () async {
    final socket = _FakeChannel();
    final client = RealtimeClient(api: api, connect: (_) => socket);

    client.start();
    await pumpEventQueue();
    final serverTime = DateTime.now().toUtc().add(const Duration(minutes: 5));
    socket.emitFrame({'t': 'READY', 'd': {'serverTime': serverTime.toIso8601String()}});
    await pumpEventQueue();

    // Used so a locally rendered "sent 2 minutes ago" agrees with server timestamps on a device whose
    // clock is wrong.
    expect(client.clockSkew.inMinutes, closeTo(5, 1));

    await client.dispose();
  });

  test('subscribing before connecting still results in a subscription', () async {
    final socket = _FakeChannel();
    final client = RealtimeClient(api: api, connect: (_) => socket);

    // A screen may subscribe in initState, before the shell has started the socket.
    client.subscribe(RealtimeClient.conversationChannel('c9'));
    await pumpEventQueue();
    socket.emitFrame({'t': 'READY'});
    await pumpEventQueue();

    expect(
      socket.sentFrames.where((f) => f['t'] == 'SUB').map((f) => f['ch']),
      ['conversation:c9'],
    );

    await client.dispose();
  });
}

/// A [WebSocketChannel] double that records what was sent and lets a test push frames back.
///
/// Extends [Fake] rather than `StreamChannelMixin` so it needs no direct dependency on
/// `stream_channel`, and so any member the client does *not* use throws loudly if it is ever reached —
/// which is more useful than a silently working stub.
class _FakeChannel extends Fake implements WebSocketChannel {
  final _incoming = StreamController<dynamic>();
  final _sink = _FakeSink();

  /// Every frame written by the client, decoded.
  List<Map<String, dynamic>> get sentFrames => _sink.sent
      .map((raw) => jsonDecode(raw as String) as Map<String, dynamic>)
      .toList(growable: false);

  void emitFrame(Map<String, Object?> frame) => _incoming.add(jsonEncode(frame));

  void emitRaw(String raw) => _incoming.add(raw);

  void close(int code) {
    _sink.closeCode = code;
    _incoming.close();
  }

  @override
  Stream<dynamic> get stream => _incoming.stream;

  @override
  WebSocketSink get sink => _sink;

  @override
  int? get closeCode => _sink.closeCode;
}

class _FakeSink extends Fake implements WebSocketSink {
  final sent = <dynamic>[];
  int? closeCode;

  @override
  void add(dynamic data) => sent.add(data);

  @override
  void addError(Object error, [StackTrace? stackTrace]) {}

  @override
  Future<void> addStream(Stream<dynamic> stream) async {
    await stream.forEach(add);
  }

  @override
  Future<void> close([int? closeCode, String? closeReason]) async {
    this.closeCode ??= closeCode;
  }

  @override
  Future<void> get done => Future.value();
}
