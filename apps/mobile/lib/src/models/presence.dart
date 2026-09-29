/// One account's presence as the viewer may know it — `PresenceService.Presence` on the API.
///
/// The server has already applied the account's own settings, so nothing here is decided locally:
///
///  - [online] is true only when they are online **and** the viewer may know. False covers both "offline"
///    and "hidden", which is intended.
///  - [lastSeen] is null whenever `SHOW_LAST_ACTIVE` does not admit the viewer, independently of [online].
///  - [visible] says whether online status is shared with this viewer at all, so the UI can stay silent
///    rather than render a permanent "offline" for somebody who simply does not share it.
class Presence {
  const Presence({required this.online, this.lastSeen, required this.visible});

  /// What an account that shares nothing with the viewer looks like.
  static const hidden = Presence(online: false, visible: false);

  final bool online;
  final DateTime? lastSeen;
  final bool visible;

  /// Whether there is anything at all to show.
  bool get hasSignal => online || lastSeen != null;

  factory Presence.fromJson(Map<String, dynamic> json) => Presence(
        online: json['online'] as bool? ?? false,
        lastSeen: json['lastSeen'] is String ? DateTime.tryParse(json['lastSeen'] as String) : null,
        visible: json['visible'] as bool? ?? false,
      );

  /// A realtime `PRESENCE` frame carries only `{online}`; the last-seen time the viewer was allowed is kept.
  /// A frame only reaches a viewer the account's presence channel admitted, so it implies [visible].
  Presence withOnline(bool value) => Presence(
        online: value,
        lastSeen: value ? lastSeen : (lastSeen == null ? null : DateTime.now().toUtc()),
        visible: true,
      );

  @override
  bool operator ==(Object other) =>
      other is Presence && other.online == online && other.lastSeen == lastSeen && other.visible == visible;

  @override
  int get hashCode => Object.hash(online, lastSeen, visible);
}
