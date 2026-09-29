import '../core/api_client.dart';
import '../models/account_preferences.dart';
import '../util/translation_rules.dart';

/// One translation (`TranslationService.Translation` on the server).
class Translation {
  const Translation({
    required this.text,
    required this.targetLanguage,
    required this.provider,
    this.sourceLanguage,
  });

  final String text;

  /// ISO-639-1 code the provider detected (else the post's stored language); null when unknown.
  final String? sourceLanguage;
  final String targetLanguage;

  /// `libretranslate`, `deepl` or `google`, for the attribution.
  final String provider;

  factory Translation.fromJson(Map<String, dynamic> json) => Translation(
        text: json['text'] as String? ?? '',
        sourceLanguage: json['sourceLanguage'] as String?,
        targetLanguage: json['targetLanguage'] as String? ?? '',
        provider: json['provider'] as String? ?? '',
      );
}

/// What "See translation" needs to know about the reader.
class TranslationReader {
  const TranslationReader({required this.reading, required this.automatic});

  static const none = TranslationReader(reading: [], automatic: false);

  /// Primary subtags: content languages, else the account language.
  final List<String> reading;

  /// "Translate posts automatically".
  final bool automatic;
}

/// `POST /api/v1/translations` for posts and comments, plus the reader's languages it is offered against.
///
/// Only used when `capabilities.translation` is on — the widgets check [AppConfig.translationAvailable] first, so
/// with no provider nothing here is called and no preference is fetched. Translations are kept for the session so
/// scrolling back or toggling never asks twice; the server caches too, keyed on the body's hash.
class TranslationService {
  TranslationService(this._api);

  final NexoraApiClient _api;

  final Map<String, Translation> _cache = {};
  Future<TranslationReader>? _reader;

  /// Automatic translation for this session: thirty requests, two at a time.
  final AutoTranslateBudget autoBudget = AutoTranslateBudget();

  /// The reader's languages and automatic choice, read once per session from `GET /users/me/preferences`. A
  /// failure is "no reading languages", which offers nothing rather than guessing.
  Future<TranslationReader> reader() => _reader ??= _api.get('/api/v1/users/me/preferences').then((json) {
        final prefs = AccountPreferences.fromJson(json as Map<String, dynamic>);
        return TranslationReader(
          reading: readingLanguages(prefs.contentLanguages, prefs.locale),
          automatic: prefs.translateAutomatically,
        );
      }).catchError((Object _) {
        _reader = null;
        return TranslationReader.none;
      });

  /// Called after the language settings are saved, so the next surface reads the new choice.
  void invalidateReader() => _reader = null;

  Translation? cached(String targetType, String targetId) => _cache['$targetType:$targetId'];

  /// Translates one post or comment into the reader's language (the server chooses it from their preferences).
  Future<Translation> translate({required String targetType, required String targetId}) async {
    final key = '$targetType:$targetId';
    final hit = _cache[key];
    if (hit != null) return hit;
    final json = await _api.post('/api/v1/translations', body: {
      'targetType': targetType,
      'targetId': targetId,
    });
    final translation = Translation.fromJson(json as Map<String, dynamic>);
    _cache[key] = translation;
    return translation;
  }

  /// Forgets everything on sign-out.
  void clear() {
    _cache.clear();
    _reader = null;
  }
}
