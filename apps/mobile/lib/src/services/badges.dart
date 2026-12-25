import 'dart:async';

import 'package:flutter/foundation.dart';

import 'message_service.dart';
import 'notification_service.dart';

typedef _BadgeIdentity = ({String? owner, int session});

/// Last confirmed unread counts for the current authenticated account only.
/// An absent response never fabricates a zero; an old session never owns a badge.
class BadgeCounts extends ChangeNotifier {
  // ignore_for_file: prefer_initializing_formals
  BadgeCounts({
    required MessageService messages,
    required NotificationService notifications,
    ({String? owner, int session}) Function()? identity,
    Stream<void>? scopeChanges,
  }) : _messages = messages,
       _notifications = notifications,
       _identity = identity,
       _scope = identity?.call() {
    _scopeChanges = scopeChanges?.listen((_) => retireIfScopeChanged());
  }

  final MessageService _messages;
  final NotificationService _notifications;
  final _BadgeIdentity Function()? _identity;
  _BadgeIdentity? _scope;
  StreamSubscription<void>? _scopeChanges;
  bool _disposed = false;

  int _unreadMessages = 0;
  int _unreadActivity = 0;
  Future<void>? _inFlight;
  int _generation = 0;

  bool get _ownsScope => !_disposed && (_identity == null ||
      (_scope?.owner != null && _scope == _identity.call()));

  int get unreadMessages => _ownsScope ? _unreadMessages : 0;
  int get unreadActivity => _ownsScope ? _unreadActivity : 0;

  /// Clears the old account even while replacement credentials have not yet
  /// been resolved to a viewer. A routine credential refresh of the same
  /// viewer/session does not invalidate an otherwise confirmed count.
  void retireIfScopeChanged() {
    if (_disposed || _identity == null) return;
    final next = _identity.call();
    if (next == _scope) return;
    _scope = next;
    reset();
  }

  /// Concurrent callers in one owner/session share one current poll.
  Future<void> refresh() {
    retireIfScopeChanged();
    if (!_ownsScope) return Future.value();
    final generation = _generation;
    return _inFlight ??= _load(generation).whenComplete(() {
      if (generation == _generation) _inFlight = null;
    });
  }

  Future<void> _load(int generation) async {
    final messageRead = _messages.unreadCount();
    final activity = await _notifications.unreadCount();
    final messages = await messageRead;
    if (!_ownsScope || generation != _generation) return;
    final nextActivity = activity ?? _unreadActivity;
    final nextMessages = messages ?? _unreadMessages;
    final changed = nextMessages != _unreadMessages || nextActivity != _unreadActivity;
    _unreadMessages = nextMessages;
    _unreadActivity = nextActivity;
    if (changed) notifyListeners();
  }

  /// The caller invokes this only after an exact mark-all receipt. An earlier
  /// poll cannot resurrect the previous unread number. A new poll can reveal
  /// notifications that arrived after the user's explicit action.
  void clearActivity() {
    retireIfScopeChanged();
    if (!_ownsScope) return;
    ++_generation;
    _inFlight = null;
    final changed = _unreadActivity != 0;
    _unreadActivity = 0;
    if (changed) notifyListeners();
  }

  /// A confirmed item-read changes the source count, not necessarily to
  /// zero. Discard a pre-action poll and get the current server count.
  Future<void> refreshAfterActivityMutation() {
    retireIfScopeChanged();
    if (!_ownsScope) return Future.value();
    ++_generation;
    _inFlight = null;
    return refresh();
  }

  /// The next account never inherits the previous counts or an outstanding poll.
  void reset() {
    if (_disposed) return;
    _generation++;
    _inFlight = null;
    _unreadMessages = 0;
    _unreadActivity = 0;
    notifyListeners();
  }

  @override
  void dispose() {
    _disposed = true;
    ++_generation;
    _scopeChanges?.cancel();
    super.dispose();
  }
}
