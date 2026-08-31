import 'dart:convert';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';

/// Durable local state that is not a credential: the last-known profile, the chosen appearance, the
/// chosen language, and the cached feed page.
///
/// Held in the platform secure store rather than `shared_preferences` for one reason that is worth
/// stating, because on its face it looks like over-engineering: the cached profile and the cached feed
/// are **other people's content and the user's own PII**, sitting on the device after the app is
/// closed. A cached feed page in plain preferences is world-readable on a rooted device, which turns an
/// offline convenience into a disclosure. The appearance preference does not need this protection, but
/// splitting the store in two to save a few bytes of encryption would mean two places to reason about
/// and two places to forget to clear on sign-out.
///
/// Everything here is **cache, never source of truth**. Each read is `null`-tolerant and each decode
/// is failure-tolerant: a shape that no longer parses is discarded rather than crashing the launch.
/// That matters because this data survives app upgrades, so yesterday's model can meet today's parser.
class LocalStore {
  LocalStore([FlutterSecureStorage? storage])
      : _storage = storage ??
            const FlutterSecureStorage(
              aOptions: AndroidOptions(encryptedSharedPreferences: true),
            );

  final FlutterSecureStorage _storage;

  static const _profileKey = 'nx_cached_profile';
  static const _themeModeKey = 'nx_theme_mode';
  static const _localeKey = 'nx_locale';
  static const _reduceMotionKey = 'nx_reduce_motion';
  static const _textScaleKey = 'nx_text_scale';
  static const _feedPrefix = 'nx_cached_feed_';
  static const _queueKey = 'nx_mutation_queue';
  static const _draftKey = 'nx_composer_draft';
  static const _recentSearchKey = 'nx_recent_searches';

  // ---------------------------------------------------------------- profile

  Future<Map<String, dynamic>?> readProfile() => _readJsonObject(_profileKey);

  Future<void> writeProfile(Map<String, dynamic> json) =>
      _storage.write(key: _profileKey, value: jsonEncode(json));

  // ------------------------------------------------------------ appearance

  /// One of `system`, `light`, `dark`. Returns null when the user has never chosen, which is
  /// deliberately distinct from having chosen `system` — only the former may be changed by a future
  /// default.
  Future<String?> readThemeMode() => _read(_themeModeKey);

  Future<void> writeThemeMode(String mode) => _storage.write(key: _themeModeKey, value: mode);

  /// A BCP 47 language tag, or null to follow the device.
  Future<String?> readLocale() => _read(_localeKey);

  Future<void> writeLocale(String? tag) => tag == null
      ? _storage.delete(key: _localeKey)
      : _storage.write(key: _localeKey, value: tag);

  Future<bool?> readReduceMotion() async {
    final raw = await _read(_reduceMotionKey);
    return raw == null ? null : raw == 'true';
  }

  Future<void> writeReduceMotion(bool value) =>
      _storage.write(key: _reduceMotionKey, value: value ? 'true' : 'false');

  Future<double?> readTextScale() async {
    final raw = await _read(_textScaleKey);
    return raw == null ? null : double.tryParse(raw);
  }

  Future<void> writeTextScale(double value) =>
      _storage.write(key: _textScaleKey, value: value.toString());

  // ----------------------------------------------------------------- feed

  /// The last page of a named feed, so a cold start on a bad connection shows content rather than a
  /// spinner. Keyed by feed name because the three feeds are different answers and caching them into
  /// one slot would show `friends` content under `following`.
  Future<List<dynamic>?> readFeed(String name) async {
    final raw = await _read('$_feedPrefix$name');
    if (raw == null) return null;
    try {
      final decoded = jsonDecode(raw);
      return decoded is List ? decoded : null;
    } catch (_) {
      return null;
    }
  }

  Future<void> writeFeed(String name, List<dynamic> items) =>
      _storage.write(key: '$_feedPrefix$name', value: jsonEncode(items));

  // -------------------------------------------------------- mutation queue

  Future<List<dynamic>> readQueue() async {
    final raw = await _read(_queueKey);
    if (raw == null) return const [];
    try {
      final decoded = jsonDecode(raw);
      return decoded is List ? decoded : const [];
    } catch (_) {
      return const [];
    }
  }

  Future<void> writeQueue(List<dynamic> entries) =>
      _storage.write(key: _queueKey, value: jsonEncode(entries));

  // ---------------------------------------------------------------- drafts

  Future<Map<String, dynamic>?> readDraft() => _readJsonObject(_draftKey);

  Future<void> writeDraft(Map<String, dynamic>? draft) => draft == null
      ? _storage.delete(key: _draftKey)
      : _storage.write(key: _draftKey, value: jsonEncode(draft));

  // -------------------------------------------------------- recent searches

  Future<List<String>> readRecentSearches() async {
    final raw = await _read(_recentSearchKey);
    if (raw == null) return const [];
    try {
      final decoded = jsonDecode(raw);
      if (decoded is! List) return const [];
      return decoded.whereType<String>().toList(growable: false);
    } catch (_) {
      return const [];
    }
  }

  Future<void> writeRecentSearches(List<String> queries) =>
      _storage.write(key: _recentSearchKey, value: jsonEncode(queries));

  // ---------------------------------------------------------------- lifecycle

  /// Clears everything that describes a signed-in person, leaving device preferences alone.
  ///
  /// Appearance, language and accessibility settings deliberately survive sign-out: they are
  /// properties of this device and this person's eyesight, not of the session, and resetting them at
  /// the sign-in screen would be a small hostility. Everything else — profile, feeds, queue, drafts,
  /// search history — is content and goes.
  Future<void> clearSessionScoped() async {
    await _storage.delete(key: _profileKey);
    await _storage.delete(key: _queueKey);
    await _storage.delete(key: _draftKey);
    await _storage.delete(key: _recentSearchKey);
    for (final name in const ['home', 'following', 'friends']) {
      await _storage.delete(key: '$_feedPrefix$name');
    }
  }

  Future<String?> _read(String key) async {
    try {
      return await _storage.read(key: key);
    } catch (_) {
      // A secure-store read can fail outright — a restored Keychain from another device, a changed
      // Android keyset. Losing a cache is not worth failing a launch over.
      return null;
    }
  }

  Future<Map<String, dynamic>?> _readJsonObject(String key) async {
    final raw = await _read(key);
    if (raw == null) return null;
    try {
      final decoded = jsonDecode(raw);
      return decoded is Map<String, dynamic> ? decoded : null;
    } catch (_) {
      return null;
    }
  }
}
