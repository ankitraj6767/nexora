import '../models/profile.dart';
import 'page_contact_rules.dart';

/// Why one link row cannot be saved as it stands.
///
/// [labelInvalid] and [tooMany] are only ever the server's answer (control or bidi characters in a label;
/// more than [ProfileLinkRules.maxLinks]): the editor cannot produce either locally, but maps them all the same.
enum ProfileLinkProblem { required, invalid, duplicate, labelTooLong, labelInvalid, tooMany }

/// Client-side mirror of the server's `ProfileLinkRules` (V1074), so the edit form can say what is wrong
/// before a round trip. The server is the authority and applies the same rules.
///
/// The address rule is a page website's — `PublicWebUrls.httpOrHttps` on the server, [PageContactRules]
/// here: absolute `http(s)`, a dotted host, no credentials, no whitespace, at most 500 characters. One rule
/// for every link a person can put in front of other people.
///
/// Pure functions, unit-tested without a widget tree (test/profile_links_test.dart).
class ProfileLinkRules {
  const ProfileLinkRules._();

  /// `ProfileLinkRules.MAX_LINKS`.
  static const int maxLinks = 5;

  /// `ProfileLinkRules.LABEL_MAX`, in code points.
  static const int labelMax = 40;

  /// `PublicWebUrls.MAX_LENGTH`.
  static const int urlMax = PageContactRules.urlMax;

  /// Whether [raw] is an address the server accepts for a profile link.
  static bool isValidUrl(String? raw) => PageContactRules.isValidWebsiteUrl(raw);

  /// The first problem with each row, by index (null for a row that is fine). A row with neither address
  /// nor label is an empty editor row: fine, and dropped by [toSave].
  static List<ProfileLinkProblem?> problems(List<ProfileLink> links) {
    final seen = <String>{};
    return [
      for (final link in links) _problem(link, seen),
    ];
  }

  static ProfileLinkProblem? _problem(ProfileLink link, Set<String> seen) {
    final url = link.url.trim();
    final label = (link.label ?? '').trim();
    if (url.isEmpty && label.isEmpty) return null;
    if (url.isEmpty) return ProfileLinkProblem.required;
    if (!isValidUrl(url)) return ProfileLinkProblem.invalid;
    if (!seen.add(url.toLowerCase())) return ProfileLinkProblem.duplicate;
    if (label.runes.length > labelMax) return ProfileLinkProblem.labelTooLong;
    return null;
  }

  /// Whether every row can be submitted as it stands.
  static bool submittable(List<ProfileLink> links) => problems(links).every((problem) => problem == null);

  /// What the PATCH sends: trimmed, empty rows dropped, blank labels omitted.
  static List<Map<String, String>> toSave(List<ProfileLink> links) => [
        for (final link in links)
          if (link.url.trim().isNotEmpty || (link.label ?? '').trim().isNotEmpty)
            {
              'url': link.url.trim(),
              if ((link.label ?? '').trim().isNotEmpty) 'label': link.label!.trim(),
            },
      ];

  /// A server refusal on `links…`, mapped back to the editor's rows: `{rowIndex: problem}`, with a whole-list
  /// problem (`links` / `TOO_MANY`) under key -1. The server numbers the list it was sent ([toSave], empty rows
  /// dropped), so its `links[i]` is the i-th non-empty row of [rows]. Empty when [details] names no link field.
  static Map<int, ProfileLinkProblem> serverProblems(Object? details, List<ProfileLink> rows) {
    if (details is! List) return const {};
    final sent = [
      for (var i = 0; i < rows.length; i++)
        if (rows[i].url.trim().isNotEmpty || (rows[i].label ?? '').trim().isNotEmpty) i,
    ];
    final pattern = RegExp(r'^links\[(\d+)\]\.(url|label)$');
    final out = <int, ProfileLinkProblem>{};
    for (final entry in details) {
      if (entry is! Map) continue;
      final field = entry['field'];
      final code = entry['code'];
      if (field is! String || !field.startsWith('links')) continue;
      if (field == 'links') {
        out[-1] = ProfileLinkProblem.tooMany;
        continue;
      }
      final match = pattern.firstMatch(field);
      if (match == null) continue;
      final index = int.parse(match.group(1)!);
      if (index >= sent.length) continue;
      final problem = match.group(2) == 'url'
          ? switch (code) {
              'REQUIRED' => ProfileLinkProblem.required,
              'DUPLICATE' => ProfileLinkProblem.duplicate,
              _ => ProfileLinkProblem.invalid,
            }
          : switch (code) {
              'TOO_LONG' => ProfileLinkProblem.labelTooLong,
              _ => ProfileLinkProblem.labelInvalid,
            };
      out.putIfAbsent(sent[index], () => problem);
    }
    return out;
  }

  /// Whether two lists are the same once trimmed and emptied rows dropped, i.e. saving would change nothing.
  static bool sameAsSaved(List<ProfileLink> edited, List<ProfileLink> saved) {
    final a = toSave(edited);
    final b = toSave(saved);
    if (a.length != b.length) return false;
    for (var i = 0; i < a.length; i++) {
      if (a[i]['url'] != b[i]['url'] || a[i]['label'] != b[i]['label']) return false;
    }
    return true;
  }
}
