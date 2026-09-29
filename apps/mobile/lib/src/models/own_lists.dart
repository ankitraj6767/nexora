/// The caller's own muted, restricted and close-friends lists — `GET /graph/mutes`, `/graph/restrictions` and
/// `/graph/close-friends`.
library;

import 'safety.dart';
import 'user_summary.dart';

/// Which of the caller's own lists a screen shows.
enum OwnListKind { muted, restricted, closeFriends }

/// One row of one of the caller's own lists — `GraphController.ListedAccountView` / `MutedAccountView`.
///
/// [handle] is null when the profile gate now withholds the account from the caller (it blocked them, went
/// private to them, or is gone). The server keeps the row anyway, so it can still be undone: the undo is keyed
/// by [userId], never by anything the name hydration returned.
class OwnListEntry {
  const OwnListEntry({
    required this.userId,
    this.handle,
    this.displayName,
    this.since,
    this.scope,
    this.expiresAt,
  });

  final String userId;
  final String? handle;
  final String? displayName;

  /// When the row was created. With [userId], the keyset cursor for the next page.
  final DateTime? since;

  /// Mutes only: where the mute applies.
  final MuteScope? scope;

  /// Mutes only: null for an open-ended mute.
  final DateTime? expiresAt;

  /// True when the server withheld the name.
  bool get unavailable => handle == null || handle!.isEmpty;

  /// The cursor that continues after this row, or null when the server sent no timestamp to key on.
  GraphCursor? get cursor {
    final at = since;
    return at == null ? null : GraphCursor(before: at, beforeId: userId);
  }

  factory OwnListEntry.fromJson(Map<String, dynamic> json) {
    final scope = json['scope'];
    return OwnListEntry(
      userId: json['userId'] as String? ?? '',
      handle: json['handle'] as String?,
      displayName: json['displayName'] as String?,
      since: _date(json['since']),
      scope: scope is String ? MuteScope.fromWire(scope) : null,
      expiresAt: _date(json['expiresAt']),
    );
  }
}

/// One page of an own list and the cursor for the next.
///
/// The server never drops a row from these lists after the fetch, so a page shorter than the limit is the last
/// one; a full page offers another, which may come back empty.
class OwnListPage {
  const OwnListPage(this.entries, this.next);

  final List<OwnListEntry> entries;
  final GraphCursor? next;

  factory OwnListPage.of(List<OwnListEntry> entries, int limit) {
    final last = entries.isEmpty ? null : entries.last;
    return OwnListPage(entries, last != null && entries.length >= limit ? last.cursor : null);
  }
}

DateTime? _date(Object? value) =>
    value is String && value.isNotEmpty ? DateTime.tryParse(value) : null;
