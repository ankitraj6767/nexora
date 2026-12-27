import 'harness.dart';

/// Synthetic native self ProfileView, with ordered links/website mirror.
Map<String, Object?> ownProfile([Map<String, Object?> fields = const {}]) {
  final result = <String, Object?>{
    ...viewerProfile,
    'relationshipLabel': 'SELF',
    'showBirthYear': false,
    'links': <Object>[],
    'joinedAt': '2026-12-01T00:00:00Z',
    ...fields,
  };
  final links = result['links'] as List;
  result['websiteUrl'] = links.isEmpty ? null : (links.first as Map)['url'];
  return result;
}

/// Applies the actual sparse native fields to a synthetic own projection.
Map<String, Object?> applyOwnPatch(
  Map<String, Object?> current,
  Map<String, dynamic> patch,
) {
  final next = <String, Object?>{...current};
  for (final key in [
    'displayName',
    'bio',
    'pronouns',
    'locationText',
    'workplace',
    'education',
  ]) {
    if (patch.containsKey(key)) {
      final value = (patch[key] as String).trim();
      next[key] = value.isEmpty ? null : value;
    }
  }
  for (final key in [
    'links',
    'showBirthYear',
    'avatarMediaId',
    'coverMediaId',
  ]) {
    if (patch.containsKey(key)) next[key] = patch[key];
  }
  if (patch['clearAvatar'] == true) {
    next['avatarMediaId'] = null;
    next['avatar'] = null;
  }
  if (patch['clearCover'] == true) {
    next['coverMediaId'] = null;
    next['cover'] = null;
  }
  return ownProfile(next);
}
