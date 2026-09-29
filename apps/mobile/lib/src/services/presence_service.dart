import 'dart:async';

import 'package:flutter/foundation.dart';

import '../core/realtime_client.dart';
import '../models/presence.dart';
import 'message_service.dart';

/// Presence: keeping the viewer online while the app is in front of them, and knowing who else is.
///
/// ## The viewer's own heartbeat
///
/// The gateway's presence TTL is 45 seconds (`PresenceStore.ONLINE_TTL`). While the realtime socket is
/// ready its 25-second `PING` *is* the heartbeat (see [RealtimeClient]), so nothing is sent twice. When the
/// socket is not ready — reconnecting, refused, a network where sockets do not survive — this sends
/// `POST /presence/heartbeat` on the same cadence instead, which is the fallback the server documents.
///
/// It only beats while the app is **foregrounded and signed in**. Backgrounding stops the timer and sends
/// `DELETE /presence`, so closing the app does not leave somebody shown online for the rest of the TTL.
/// The lifecycle edges come from `NexoraApp`'s `AppLifecycleListener`; the session edges from `Services`.
///
/// ## Other people
///
/// [query] asks `POST /presence/query` and caches the answers; [watch] also subscribes to their
/// `presence:{id}` channels so a `PRESENCE` frame (`{online}` only — the gateway never sends last-seen
/// over the socket) updates the cache live. Every value here is what the server decided the viewer may
/// know; nothing is inferred locally.
class PresenceService extends ChangeNotifier {
  PresenceService({
    required this._messages,
    required this._realtime,
    this.interval = const Duration(seconds: 25),
    this.heartbeat = true,
  }) {
    _frames = _realtime.frames.listen(_onFrame);
  }

  final MessageService _messages;
  final RealtimeClient _realtime;

  /// Well under the 45-second TTL, matching the socket's ping, so one missed beat does not flip anybody
  /// offline.
  final Duration interval;

  /// False in widget tests that run the whole service graph: the state is still tracked, but nothing is
  /// sent and no periodic timer is left pending when the test ends (the same reason analytics has
  /// `timers: false`).
  final bool heartbeat;

  late final StreamSubscription<RealtimeFrame> _frames;
  Timer? _timer;
  bool _active = false;
  bool _signedIn = false;
  bool _foreground = true;
  bool _disposed = false;

  final Map<String, Presence> _known = {};
  final Map<String, int> _watchers = {};

  /// Whether the viewer is being kept online: signed in and in the foreground.
  bool get beating => _active;

  /// The last answer for [userId], or null when it has never been asked.
  Presence? of(String userId) => _known[userId];

  // ------------------------------------------------------------ own heartbeat

  /// A session appeared or went away.
  void setSignedIn(bool signedIn) {
    if (_signedIn == signedIn) return;
    _signedIn = signedIn;
    if (!signedIn) {
      // The session is already gone (or going), so there is nothing to authenticate a DELETE with; the
      // server's sign-out and the TTL take the account offline.
      _stop();
      _known.clear();
      _watchers.clear();
      return;
    }
    _update();
  }

  /// The app came back to the front.
  void onForeground() {
    if (_foreground) return;
    _foreground = true;
    _update();
  }

  /// The app went behind something else, or the screen locked.
  void onBackground() {
    if (!_foreground) return;
    _foreground = false;
    final wasBeating = beating;
    _stop();
    if (wasBeating && _signedIn && heartbeat) _messages.goOffline().ignore();
  }

  void _update() {
    if (_disposed || !_signedIn || !_foreground) {
      _stop();
      return;
    }
    if (_active) return;
    _active = true;
    if (!heartbeat) return;
    _beat();
    _timer = Timer.periodic(interval, (_) => _beat());
  }

  void _beat() {
    // The socket's own PING is the heartbeat while it is up; sending both would only double the traffic.
    if (_realtime.isReady) return;
    _messages.heartbeat().ignore();
  }

  void _stop() {
    _active = false;
    _timer?.cancel();
    _timer = null;
  }

  // ------------------------------------------------------------ other people

  /// Asks the server about [userIds] and caches the answers. Returns what is known afterwards.
  Future<Map<String, Presence>> query(Iterable<String> userIds) async {
    final ids = userIds.where((id) => id.isNotEmpty).toSet().toList(growable: false);
    if (ids.isEmpty) return const {};
    final answers = await _messages.presence(ids);
    if (_disposed) return answers;
    var changed = false;
    answers.forEach((id, presence) {
      if (_known[id] != presence) {
        _known[id] = presence;
        changed = true;
      }
    });
    if (changed) notifyListeners();
    return {for (final id in ids) if (_known[id] != null) id: _known[id]!};
  }

  /// Queries [userId] and subscribes to their presence channel until [unwatch]. Reference-counted, so two
  /// screens watching the same person do not unsubscribe each other. The gateway refuses a subscription the
  /// account's settings do not admit, which is harmless: the queried answer still stands.
  Future<Presence?> watch(String userId) async {
    if (userId.isEmpty) return null;
    final count = _watchers[userId] ?? 0;
    _watchers[userId] = count + 1;
    if (count == 0) _realtime.subscribe(RealtimeClient.presenceChannel(userId));
    final answers = await query([userId]);
    return answers[userId];
  }

  void unwatch(String userId) {
    final count = _watchers[userId];
    if (count == null) return;
    if (count <= 1) {
      _watchers.remove(userId);
      _realtime.unsubscribe(RealtimeClient.presenceChannel(userId));
    } else {
      _watchers[userId] = count - 1;
    }
  }

  void _onFrame(RealtimeFrame frame) {
    if (frame.type != 'PRESENCE') return;
    final channel = frame.channel;
    const prefix = 'presence:';
    if (channel == null || !channel.startsWith(prefix)) return;
    final userId = channel.substring(prefix.length);
    final online = frame.data?['online'];
    if (online is! bool) return;
    final previous = _known[userId] ?? const Presence(online: false, visible: true);
    final next = previous.withOnline(online);
    if (next == previous) return;
    _known[userId] = next;
    notifyListeners();
  }

  @override
  void dispose() {
    _disposed = true;
    _stop();
    _frames.cancel();
    super.dispose();
  }
}
