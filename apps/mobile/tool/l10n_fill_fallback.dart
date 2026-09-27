// Fills every key Arabic has not translated yet with its English text, explicitly.
//
//   dart run tool/l10n_fill_fallback.dart          # rewrite app_ar.arb + l10n-ar-fallback.json
//   dart run tool/l10n_fill_fallback.dart --check  # exit 1 if either is out of date (CI)
//
// Why not just leave the keys out: gen-l10n would fall back to English anyway, but it would also print
// an "untranslated messages" warning on every build and list ~900 keys in l10n-untranslated.json, which
// is then useless for spotting a *Hindi* key somebody forgot. Arabic is a partial locale by decision
// (navigation and common actions translated, the rest in English until a translator is booked), so the
// English is written into app_ar.arb on purpose and the list of those keys is kept in
// l10n-ar-fallback.json, where a translator can pick it up and a reviewer can see it shrink.
//
// A key counts as fallback when its Arabic value is byte-identical to the English one. Translating a
// key in app_ar.arb removes it from the list on the next run; nothing else needs to change.
import 'dart:convert';
import 'dart:io';

const _arbDir = 'lib/src/l10n';
const _fallbackList = 'l10n-ar-fallback.json';

void main(List<String> args) {
  final check = args.contains('--check');
  final en = _read('$_arbDir/app_en.arb');
  final arFile = File('$_arbDir/app_ar.arb');
  final ar = _read(arFile.path);

  final next = <String, Object?>{'@@locale': 'ar'};
  final fallback = <String>[];
  for (final entry in en.entries) {
    final key = entry.key;
    if (key.startsWith('@')) continue;
    final translated = ar[key];
    final value = translated ?? entry.value;
    next[key] = value;
    if (value == entry.value) fallback.add(key);
  }

  const encoder = JsonEncoder.withIndent('  ');
  final arOut = '${encoder.convert(next)}\n';
  final listOut = '${encoder.convert({'ar': fallback})}\n';

  final listFile = File(_fallbackList);
  final stale = arFile.readAsStringSync() != arOut ||
      !listFile.existsSync() ||
      listFile.readAsStringSync() != listOut;
  if (check) {
    if (stale) {
      stderr.writeln('app_ar.arb or $_fallbackList is out of date. Run: dart run tool/l10n_fill_fallback.dart');
      exitCode = 1;
    }
    return;
  }
  arFile.writeAsStringSync(arOut);
  listFile.writeAsStringSync(listOut);
  stdout.writeln('app_ar.arb: ${next.length - 1} keys, ${fallback.length} in English fallback.');
}

Map<String, Object?> _read(String path) =>
    (jsonDecode(File(path).readAsStringSync()) as Map<String, dynamic>).cast<String, Object?>();
