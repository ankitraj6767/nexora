/// Pure helpers behind the composer's draft and attachment tray, kept free of widgets so they are unit-tested.
library;

/// One attachment as the autosaved draft records it: the server's asset id and what the tray needs to draw it.
/// Never the bytes — the asset is already on the server.
class DraftAttachment {
  const DraftAttachment({
    required this.assetId,
    required this.contentType,
    this.name = '',
    this.altText = '',
  });

  final String assetId;
  final String contentType;
  final String name;
  final String altText;
}

/// The attachments of a stored draft, in their saved order.
///
/// Tolerant by design: the draft is local JSON written by an older or newer build, so an entry without a usable
/// id is skipped rather than failing the restore, and a repeated id is kept once (attaching the same asset twice
/// is refused by the server). At most [max] entries — a draft can never hold more than a post may carry.
List<DraftAttachment> parseDraftAttachments(Object? json, {int max = 20}) {
  if (json is! List) return const [];
  final seen = <String>{};
  final result = <DraftAttachment>[];
  for (final entry in json) {
    if (result.length >= max) break;
    if (entry is! Map) continue;
    final id = entry['assetId'];
    if (id is! String || id.trim().isEmpty || !seen.add(id)) continue;
    final type = entry['contentType'];
    final name = entry['name'];
    final alt = entry['altText'];
    result.add(DraftAttachment(
      assetId: id,
      contentType: type is String && type.isNotEmpty ? type : 'image/jpeg',
      name: name is String ? name : '',
      altText: alt is String ? alt : '',
    ));
  }
  return result;
}

/// Moves the item at [from] to position [to] in place, for the drag handle and the accessible Move buttons
/// alike. [to] is the index the item should end up at; out-of-range values are clamped, so a Move earlier on the
/// first item (or later on the last) is a no-op rather than an error.
///
/// @return whether the order changed
bool moveItem<T>(List<T> items, int from, int to) {
  if (from < 0 || from >= items.length) return false;
  final target = to.clamp(0, items.length - 1);
  if (target == from) return false;
  final item = items.removeAt(from);
  items.insert(target, item);
  return true;
}
