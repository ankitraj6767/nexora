import 'package:flutter/foundation.dart';

import 'message_service.dart';
import 'notification_service.dart';

/// Unread counts for the two places that carry a badge: the Messages tab and Home's notification bell.
///
/// A listenable in the services container rather than state inside the shell, because the two badges now
/// live on different widgets — the tab bar belongs to the shell, the bell belongs to the Home app bar — and
/// both must show the same number. The shell still owns *when* to refresh (socket frames, a slow poll);
/// anything that changes a count, like marking everything read, calls [refresh] so the other surface
/// catches up without waiting for the poll.
class BadgeCounts extends ChangeNotifier {
  // Private fields, public parameter names — the same trade-off as NexoraApiClient and Outbox.
  // ignore_for_file: prefer_initializing_formals
  BadgeCounts({required MessageService messages, required NotificationService notifications})
      : _messages = messages,
        _notifications = notifications;

  final MessageService _messages;
  final NotificationService _notifications;

  int _unreadMessages = 0;
  int _unreadActivity = 0;
  Future<void>? _inFlight;
  int _generation = 0;

  int get unreadMessages => _unreadMessages;
  int get unreadActivity => _unreadActivity;

  /// Refreshes both counts. Concurrent callers in the same account share one poll.
  Future<void> refresh() {
    final generation = _generation;
    return _inFlight ??= _load(generation).whenComplete(() {
      if (generation == _generation) _inFlight = null;
    });
  }

  Future<void> _load(int generation) async {
    final messageRead = _messages.unreadCount();
    final activity = await _notifications.unreadCount();
    final messages = await messageRead;
    if (generation != _generation) return;
    final nextActivity = activity ?? _unreadActivity;
    final changed = messages != _unreadMessages || nextActivity != _unreadActivity;
    _unreadMessages = messages;
    _unreadActivity = nextActivity;
    if (changed) notifyListeners();
  }

  /// Zeroes the activity badge immediately after the person marks everything read, before the server's
  /// count is re-fetched — the one optimistic update here, because it only ever hides a number the person
  /// has just acted on.
  void clearActivity() {
    if (_unreadActivity == 0) return;
    _unreadActivity = 0;
    notifyListeners();
  }

  /// The next account must not inherit the last counts or an outstanding poll.
  void reset() {
    _generation++;
    _inFlight = null;
    _unreadMessages = 0;
    _unreadActivity = 0;
    notifyListeners();
  }
}
