import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

/// Guards for the localisation files that `flutter gen-l10n` does not enforce on its own.
void main() {
  Map<String, dynamic> arb(String locale) =>
      jsonDecode(File('lib/src/l10n/app_$locale.arb').readAsStringSync()) as Map<String, dynamic>;

  final en = arb('en');
  final keys = en.keys.where((k) => !k.startsWith('@')).toList();

  Set<String> placeholders(String message) =>
      RegExp(r'\{(\w+)(\}|,\s*(plural|select|number|date))').allMatches(message).map((m) => m.group(1)!).toSet();

  for (final locale in ['hi', 'ar']) {
    test('$locale has every key, with the same placeholders', () {
      final other = arb(locale);
      final missing = keys.where((k) => !other.containsKey(k)).toList();
      expect(missing, isEmpty, reason: '$locale is missing keys');
      for (final key in keys) {
        expect(
          placeholders(other[key] as String),
          placeholders(en[key] as String),
          reason: '$locale.$key placeholders differ from English',
        );
      }
      final stale = other.keys.where((k) => !k.startsWith('@') && !en.containsKey(k)).toList();
      expect(stale, isEmpty, reason: '$locale has keys English no longer has');
    });
  }

  test('gen-l10n reports nothing untranslated', () {
    final file = File('l10n-untranslated.json');
    // Only exists after `flutter gen-l10n`; CI runs that first.
    if (!file.existsSync()) return;
    expect(jsonDecode(file.readAsStringSync()), isEmpty);
  });

  test('Hindi is actually translated, not English copied across', () {
    final hi = arb('hi');
    // A few keys may legitimately be identical (a brand, a pure format like "{label} ({count})"); a large
    // number means a merge copied English in.
    final same = keys.where((k) => hi[k] == en[k] && RegExp('[A-Za-z]{4,}').hasMatch(en[k] as String));
    expect(same.length, lessThan(12), reason: 'Untranslated Hindi: ${same.join(', ')}');
  });

  test('Arabic translates navigation and common actions; the rest is an explicit English fallback', () {
    final ar = arb('ar');
    final required = keys.where((k) => RegExp(r'^(nav|action|state|feed|network|welcome)[A-Z]').hasMatch(k));
    final untranslated = required.where((k) => ar[k] == en[k]).toList();
    expect(untranslated, isEmpty, reason: 'Arabic must translate: ${untranslated.join(', ')}');

    final fallback = (jsonDecode(File('l10n-ar-fallback.json').readAsStringSync()) as Map)['ar'] as List;
    final actual = keys.where((k) => ar[k] == en[k]).toList();
    expect(fallback, actual, reason: 'Run: dart run tool/l10n_fill_fallback.dart');
  });

  test('no hardcoded Text literals under lib/src/features', () {
    final offenders = <String>[];
    // A literal starting with a letter, directly or on the next line. Brand endonyms are allowed.
    final pattern = RegExp(r"""Text\(\s*['"][A-Za-z]""");
    const allowed = ["Text('English')", "Text('nexora.app/"];
    for (final file in Directory('lib/src/features').listSync(recursive: true).whereType<File>()) {
      if (!file.path.endsWith('.dart')) continue;
      final source = file.readAsStringSync();
      for (final match in pattern.allMatches(source)) {
        final snippet = source.substring(match.start, (match.end + 20).clamp(0, source.length));
        if (allowed.any(snippet.startsWith)) continue;
        final line = '\n'.allMatches(source.substring(0, match.start)).length + 1;
        offenders.add('${file.path}:$line  ${snippet.split('\n').first}');
      }
    }
    expect(offenders, isEmpty, reason: offenders.join('\n'));
  });
}
