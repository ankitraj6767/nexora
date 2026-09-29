import 'dart:async';

import '../models/account_preferences.dart';

// "See translation" rules (brief §56), free of Flutter so they can be unit-tested.
//
// The server translates (`POST /api/v1/translations`) only when `capabilities.translation` is on; these decide
// when the app offers it and how the attribution reads.

/// What the reader reads in, as primary subtags: their content languages, else their account language.
List<String> readingLanguages(List<String> contentLanguages, String? locale) {
  final chosen = <String>[];
  for (final tag in contentLanguages) {
    final code = primaryLanguageSubtag(tag);
    if (code.isNotEmpty && !chosen.contains(code)) chosen.add(code);
  }
  if (chosen.isNotEmpty) return chosen;
  final own = locale == null ? '' : primaryLanguageSubtag(locale);
  return own.isEmpty ? const [] : [own];
}

/// Whether to offer a translation of text in [language]: only when it is known and not one the reader reads.
/// An unknown or undetermined language offers nothing — the button would be a guess, and usually a wrong one.
bool offersTranslation(String? language, List<String> reading) {
  final code = language == null ? '' : primaryLanguageSubtag(language);
  if (code.isEmpty || code == 'und' || code == 'zxx' || code == 'mul') return false;
  if (reading.isEmpty) return false;
  return !reading.contains(code);
}

/// The provider's own product name for the attribution; an unknown id is shown as sent.
String translationProviderName(String? provider) => switch (provider) {
      'libretranslate' => 'LibreTranslate',
      'deepl' => 'DeepL',
      'google' => 'Google Translate',
      null => '',
      final other => other,
    };

/// The automatic-translation budget for one app session: at most [limit] requests, at most [concurrency] at once.
/// Automatic translation spends the reader's hourly allowance and the deployment's provider quota, so a long
/// scroll must not become an unbounded burst; past the budget the manual control remains.
class AutoTranslateBudget {
  AutoTranslateBudget({this.limit = 30, this.concurrency = 2});

  final int limit;
  final int concurrency;
  int _started = 0;
  int _active = 0;
  final List<void Function()> _waiting = [];

  int get remaining => (limit - _started).clamp(0, limit);

  /// Runs [task] within the budget; null, without running it, once the budget is spent.
  Future<T?> run<T>(Future<T> Function() task) async {
    if (_started >= limit) return null;
    _started++;
    if (_active >= concurrency) {
      await _enqueue();
    }
    _active++;
    try {
      return await task();
    } finally {
      _active--;
      if (_waiting.isNotEmpty) _waiting.removeAt(0)();
    }
  }

  Future<void> _enqueue() {
    final completer = Completer<void>();
    _waiting.add(completer.complete);
    return completer.future;
  }
}
