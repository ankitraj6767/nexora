import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:web_socket_channel/web_socket_channel.dart';
import 'package:web_socket_channel/status.dart' as ws_status;

import '../config/environment.dart';
import 'api_client.dart';

/// A frame from the gateway: `{"t": type, "ch": channel, "d": payload}`.
///
/// Matches `backend/realtime/.../Frames.java` exactly. Error frames carry `code`/`message` at the top
/// level rather than inside `d`, which is why those are separate fields here rather than read out of
/// the payload.
@immutable
class RealtimeFrame {
  const RealtimeFrame({required this.type, this.channel, this.data, this.code, this.message});

  final String type;
  final String? channel;
  final Map<String, dynamic>? data;
  final String? code;
  final String? message;

  static RealtimeFrame? tryParse(String raw) {
    try {
      final decoded = jsonDecode(raw);
      if (decoded is! Map<String, dynamic>) return null;
      final type = decoded['t'];
      if (type is! String) return null;
      return RealtimeFrame(
        type: type,
        channel: decoded['ch'] as String?,
        data: decoded['d'] is Map<String, dynamic> ? decoded['d'] as Map<String, dynamic> : null,
        code: decoded['code'] as String?,
        message: decoded['message'] as String?,
      );
    } catch (_) {
      return null;
    }
  }
}

/// Connection state, for a UI that wants to say something truthful about the socket.
enum RealtimeStatus { idle, connecting, ready, reconnecting, closed }

/// The client half of the `/ws` protocol.
///
/// Owns three things that are easy to get wrong separately and impossible to get right separately:
///
///  - **The handshake.** Connect, send `AUTH`, wait for `READY`. Nothing else may be sent before
///    `READY`; the gateway closes the socket with 4401 for a frame that arrives out of order, so
///    outbound frames are queued until the handshake completes rather than raced against it.
///  - **Desired subscriptions.** The set of channels the app wants is held here and **re-sent after
///    every reconnect**. A socket that reconnects without resubscribing looks perfectly healthy and
///    delivers nothing, which is the single most common realtime bug.
///  - **Reconnect with backoff.** Exponential with jitter, and it distinguishes close codes: 4401
///    means the token is the problem, so reconnecting with the same token would spin. 4429 means slow
///    down. 1012 means the server is restarting and will be back.
class RealtimeClient {
  RealtimeClient({required this._api, WebSocketChannel Function(Uri)? connect})
      : _connect = connect ?? WebSocketChannel.connect;

  final NexoraApiClient _api;
  final WebSocketChannel Function(Uri) _connect;

  WebSocketChannel? _channel;
  StreamSubscription<dynamic>? _socketSub;
  Timer? _pingTimer;
  Timer? _reconnectTimer;
  int _attempt = 0;
  bool _disposed = false;
  bool _ready = false;
  bool _wantConnection = false;

  /// Channels the app wants to be subscribed to, independent of whether a socket currently exists.
  final Set<String> _desired = <String>{};

  /// Frames written before `READY`, replayed in order once the handshake completes.
  final List<Map<String, Object?>> _pending = [];

  final _frames = StreamController<RealtimeFrame>.broadcast();
  final _status = ValueNotifier<RealtimeStatus>(RealtimeStatus.idle);

  /// Every inbound data frame. Screens filter by `type` and `channel`.
  Stream<RealtimeFrame> get frames => _frames.stream;

  /// Observable connection state, for an "reconnecting…" affordance.
  ValueListenable<RealtimeStatus> get status => _status;

  bool get isReady => _ready;

  /// Offset between this device's clock and the server's, from the `READY` frame.
  ///
  /// Used so a locally rendered "sent 2 minutes ago" agrees with server timestamps on a device whose
  /// clock is wrong — which is common enough that the gateway sends `serverTime` specifically for it.
  Duration clockSkew = Duration.zero;

  // ---------------------------------------------------------------- lifecycle

  /// Opens the socket if there is a session. Safe to call repeatedly.
  void start() {
    if (_disposed || !_api.hasSession) return;
    _wantConnection = true;
    if (_channel == null) _open();
  }

  /// Closes the socket and forgets the desired subscriptions. Called on sign-out.
  Future<void> stop() async {
    _wantConnection = false;
    _desired.clear();
    _pending.clear();
    await _teardown(ws_status.normalClosure);
    _status.value = RealtimeStatus.closed;
  }

  Future<void> dispose() async {
    _disposed = true;
    _wantConnection = false;
    await _teardown(ws_status.normalClosure);
    await _frames.close();
    _status.dispose();
  }

  // ------------------------------------------------------------ subscriptions

  /// Declares interest in a channel. Sent now if ready, and re-sent after any reconnect.
  ///
  /// Deliberately **not** queued when the socket is not ready: the desired set is replayed wholesale on
  /// `READY`, so queueing as well would send every subscription twice. The gateway treats a duplicate
  /// `SUB` as idempotent, so this was invisible in behaviour — but it doubled the frame cost of opening a
  /// screen, and the frame budget is enforced by closing the socket with 4429.
  void subscribe(String channel) {
    if (!_desired.add(channel)) return;
    if (_ready) _sendNow({'t': 'SUB', 'ch': channel});
    start();
  }

  /// Drops interest in a channel.
  ///
  /// Only sends `UNSUB` when the socket is ready. If it is not, removing the channel from the desired set
  /// is sufficient and correct — a reconnected socket subscribes to what is desired at that moment, so
  /// there is no subscription on the server to undo.
  void unsubscribe(String channel) {
    if (!_desired.remove(channel)) return;
    if (_ready) _sendNow({'t': 'UNSUB', 'ch': channel});
  }

  static String conversationChannel(String conversationId) => 'conversation:$conversationId';

  static String userChannel(String userId) => 'user:$userId';

  static String presenceChannel(String userId) => 'presence:$userId';

  // ---------------------------------------------------------------- outbound

  /// Sends a message over the socket.
  ///
  /// [clientId] is the caller's own idempotency handle: the gateway echoes it back on the `MSG` frame,
  /// which is how an optimistic bubble is matched to its confirmation instead of being rendered twice.
  void sendMessage({required String conversationId, required String body, required String clientId}) {
    _write({
      't': 'MSG_SEND',
      'ch': conversationChannel(conversationId),
      'body': body,
      'clientId': clientId,
    });
  }

  void sendTyping(String conversationId) =>
      _write({'t': 'TYPING', 'ch': conversationChannel(conversationId)});

  void sendRead({required String conversationId, required String messageId}) => _write({
        't': 'READ',
        'ch': conversationChannel(conversationId),
        'messageId': messageId,
      });

  // ---------------------------------------------------------------- internals

  void _open() {
    final token = _api.tokens?.accessToken;
    if (token == null) return;

    _status.value = _attempt == 0 ? RealtimeStatus.connecting : RealtimeStatus.reconnecting;
    _ready = false;

    try {
      final channel = _connect(Uri.parse(Environment.realtimeUrl));
      _channel = channel;
      _socketSub = channel.stream.listen(
        _onFrame,
        onError: (Object _) => _scheduleReconnect(),
        onDone: () {
          // closeCode is only available once the socket is done.
          final code = _channel?.closeCode;
          _onClosed(code);
        },
        cancelOnError: true,
      );
      // AUTH first and immediately: the gateway enforces a deadline for it and closes 4401 otherwise.
      channel.sink.add(jsonEncode({'t': 'AUTH', 'token': token}));
    } catch (_) {
      _scheduleReconnect();
    }
  }

  void _onFrame(dynamic raw) {
    if (raw is! String) return;
    final frame = RealtimeFrame.tryParse(raw);
    if (frame == null) return;

    switch (frame.type) {
      case 'READY':
        _ready = true;
        _attempt = 0;
        _status.value = RealtimeStatus.ready;
        final serverTime = frame.data?['serverTime'];
        if (serverTime is String) {
          final parsed = DateTime.tryParse(serverTime);
          if (parsed != null) clockSkew = parsed.difference(DateTime.now().toUtc());
        }
        // Re-declare every desired channel. This is what makes a reconnect actually restore delivery
        // rather than producing a connected socket with no subscriptions.
        for (final channel in _desired) {
          _sendNow({'t': 'SUB', 'ch': channel});
        }
        final queued = List<Map<String, Object?>>.from(_pending);
        _pending.clear();
        for (final frame in queued) {
          _sendNow(frame);
        }
        _startPing();
        break;

      case 'ERROR':
        // A domain refusal, not a protocol failure — the gateway keeps the socket open. Forwarded so
        // the screen that caused it can show the server's own message.
        _frames.add(frame);
        break;

      case 'PONG':
        break;

      default:
        _frames.add(frame);
    }
  }

  void _onClosed(int? closeCode) {
    _ready = false;
    _pingTimer?.cancel();
    _pingTimer = null;

    if (_disposed || !_wantConnection) {
      _status.value = RealtimeStatus.closed;
      return;
    }

    // 4401: the token was refused. Reconnecting with the same one would spin, so the socket stays shut
    // and waits to be restarted — which `start()` does after the next successful refresh, since the
    // HTTP client owns token renewal and is the only thing that can fix this.
    if (closeCode == 4401) {
      _status.value = RealtimeStatus.closed;
      _channel = null;
      return;
    }

    _scheduleReconnect(rateLimited: closeCode == 4429);
  }

  void _scheduleReconnect({bool rateLimited = false}) {
    if (_disposed || !_wantConnection) return;
    _reconnectTimer?.cancel();
    _channel = null;
    _socketSub?.cancel();
    _socketSub = null;
    _ready = false;
    _status.value = RealtimeStatus.reconnecting;

    _attempt = (_attempt + 1).clamp(1, 8);
    // Exponential with jitter. Jitter is not decoration: without it, every client dropped by one pod
    // restart reconnects in the same instant and knocks the replacement over too.
    final base = rateLimited ? 5000 : 500;
    final backoffMs = base * (1 << (_attempt - 1));
    final cappedMs = backoffMs.clamp(base, 30000);
    final jitterMs = (DateTime.now().microsecondsSinceEpoch % 500);

    _reconnectTimer = Timer(Duration(milliseconds: cappedMs + jitterMs), () {
      if (_wantConnection) _open();
    });
  }

  void _startPing() {
    _pingTimer?.cancel();
    // The gateway treats a ping as the presence heartbeat, so this interval must stay well under the
    // presence TTL — it is one mechanism, not two, and a longer interval here silently makes people
    // appear offline while connected.
    _pingTimer = Timer.periodic(const Duration(seconds: 25), (_) {
      if (_ready) _sendNow({'t': 'PING'});
    });
  }

  void _write(Map<String, Object?> frame) {
    if (_ready) {
      _sendNow(frame);
      return;
    }
    // Queued rather than dropped, and bounded rather than unbounded: a socket that never comes back
    // must not accumulate a session's worth of frames to flush at once.
    if (_pending.length < 64) _pending.add(frame);
    start();
  }

  void _sendNow(Map<String, Object?> frame) {
    try {
      _channel?.sink.add(jsonEncode(frame));
    } catch (_) {
      // The sink closed between the readiness check and the write. The reconnect path will handle it.
    }
  }

  Future<void> _teardown(int closeCode) async {
    _reconnectTimer?.cancel();
    _reconnectTimer = null;
    _pingTimer?.cancel();
    _pingTimer = null;
    await _socketSub?.cancel();
    _socketSub = null;
    _ready = false;
    try {
      await _channel?.sink.close(closeCode);
    } catch (_) {
      // Already gone.
    }
    _channel = null;
  }
}
