// Client-side mirrors of the caption checks in `CaptionService` (backend), so the sheet can say what is
// wrong before a round trip. The server still decides; these only avoid a request that can only fail.

/// Most code points in a caption label — `CaptionService.MAX_LABEL`.
const captionLabelMaxLength = 80;

/// Longest language tag the server accepts — `@Size(max = 35)` and the canonical-length check.
const captionLanguageMaxLength = 35;

final _alpha = RegExp(r'^[A-Za-z]+$');
final _digits = RegExp(r'^[0-9]+$');
final _alnum = RegExp(r'^[A-Za-z0-9]+$');

/// A well-formed BCP-47 tag canonicalised the way the server does (`EN-gb` → `en-GB`), or null.
///
/// Mirrors `CaptionService.canonicalLanguage`: trimmed, `_` read as `-`, at most 35 characters; a 2–3 letter
/// primary language (an extlang, `zh-yue`, becomes the language as `java.util.Locale` makes it); an
/// optional 4-letter script, 2-letter or 3-digit region and variants; and **no** extensions (`-u-…`) or
/// private use (`-x-…`), which the server refuses rather than carrying into a playlist attribute.
String? canonicalCaptionLanguage(String raw) {
  final value = raw.trim().replaceAll('_', '-');
  if (value.isEmpty || value.length > captionLanguageMaxLength) return null;
  final parts = value.split('-');
  if (parts.any((p) => p.isEmpty)) return null;
  var i = 0;
  var language = parts[i++];
  if (!_alpha.hasMatch(language) || language.length < 2 || language.length > 8) return null;
  // Up to three extlangs after a 2–3 letter language; Locale adopts the first as the language.
  if (language.length <= 3) {
    var extlangs = 0;
    while (i < parts.length && extlangs < 3 && parts[i].length == 3 && _alpha.hasMatch(parts[i])) {
      if (extlangs == 0) language = parts[i];
      i++;
      extlangs++;
    }
  }
  if (language.length > 3) return null;
  String? script;
  if (i < parts.length && parts[i].length == 4 && _alpha.hasMatch(parts[i])) {
    script = parts[i++];
  }
  String? region;
  if (i < parts.length &&
      ((parts[i].length == 2 && _alpha.hasMatch(parts[i])) ||
          (parts[i].length == 3 && _digits.hasMatch(parts[i])))) {
    region = parts[i++];
  }
  final variants = <String>[];
  while (i < parts.length && _isVariant(parts[i])) {
    variants.add(parts[i++]);
  }
  // Anything left is an extension, private use or simply ill-formed; all are refused.
  if (i != parts.length) return null;
  final canonical = [
    language.toLowerCase(),
    if (script != null) '${script[0].toUpperCase()}${script.substring(1).toLowerCase()}',
    if (region != null) region.toUpperCase(),
    ...variants,
  ].join('-');
  return canonical.length <= captionLanguageMaxLength ? canonical : null;
}

bool _isVariant(String part) {
  if (!_alnum.hasMatch(part)) return false;
  if (part.length >= 5 && part.length <= 8) return true;
  return part.length == 4 && _digits.hasMatch(part[0]);
}

/// Why a caption label cannot be used.
enum CaptionLabelProblem { required, tooLong, invalidCharacters }

/// Mirrors `CaptionService.validLabel`: 1–80 code points after trimming, with no quote, C0/C1 control,
/// DEL or line/paragraph separator. Null when the label is fine.
CaptionLabelProblem? captionLabelProblem(String raw) {
  final value = raw.trim();
  final length = value.runes.length;
  if (length == 0) return CaptionLabelProblem.required;
  if (length > captionLabelMaxLength) return CaptionLabelProblem.tooLong;
  final clean = value.runes.every((cp) =>
      cp >= 0x20 &&
      cp != 0x7f &&
      cp != 0x22 &&
      !(cp >= 0x80 && cp <= 0x9f) &&
      cp != 0x2028 &&
      cp != 0x2029);
  return clean ? null : CaptionLabelProblem.invalidCharacters;
}
