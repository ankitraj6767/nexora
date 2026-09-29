import 'dart:convert';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';

/// Durable local state that is not a credential: the last-known profile, the chosen appearance, the
/// chosen language, the cached feed page, and a small LRU of other people's profiles.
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
  static const _profileCacheKey = 'nx_cached_profiles';
  static const _dataSaverKey = 'nx_data_saver';
  static const _analyticsKey = 'nx_analytics_state';
  static const _inboxKey = 'nx_cached_inbox';
  static const _notificationsKey = 'nx_cached_notifications';
  static const _recentEmojiKey = 'nx_recent_emoji';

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

  /// One of `off`, `cellular`, `always`; null when never chosen.
  Future<String?> readDataSaver() => _read(_dataSaverKey);

  Future<void> writeDataSaver(String mode) => _storage.write(key: _dataSaverKey, value: mode);

  // ------------------------------------------------------------- analytics

  /// The analytics queue and its identifiers (`AnalyticsService`), as one JSON object.
  ///
  /// Not in [clearSessionScoped]: the service itself decides what survives a sign-out (strictly-necessary
  /// events do, consent-gated ones do not, and the anonymous id rotates), and a blanket delete here would
  /// race it.
  Future<Map<String, dynamic>?> readAnalyticsState() => _readJsonObject(_analyticsKey);

  Future<void> writeAnalyticsState(Map<String, dynamic> state) =>
      _storage.write(key: _analyticsKey, value: jsonEncode(state));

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

  // ------------------------------------------------ inbox and notifications

  /// The first page of the inbox, as the API sent it, so Messages opens offline to the last-known list
  /// rather than an error. Other people's names and message previews, hence this store.
  Future<List<dynamic>?> readCachedInbox() => _readJsonList(_inboxKey);

  Future<void> writeCachedInbox(List<dynamic> conversations) =>
      _storage.write(key: _inboxKey, value: jsonEncode(conversations));

  /// The first page of Activity (`items`, raw) and the summaries of the accounts named in it (`actors`).
  Future<Map<String, dynamic>?> readCachedNotifications() => _readJsonObject(_notificationsKey);

  Future<void> writeCachedNotifications(Map<String, dynamic> snapshot) =>
      _storage.write(key: _notificationsKey, value: jsonEncode(snapshot));

  // ------------------------------------------------------------------ emoji

  /// Emoji picked recently, most recent first. A property of the device's keyboard habits rather than of
  /// the session, so, like appearance, it survives sign-out.
  Future<List<String>> readRecentEmoji() async {
    final decoded = await _readJsonList(_recentEmojiKey);
    return decoded?.whereType<String>().toList(growable: false) ?? const [];
  }

  Future<void> writeRecentEmoji(List<String> emoji) =>
      _storage.write(key: _recentEmojiKey, value: jsonEncode(emoji));

  Future<List<dynamic>?> _readJsonList(String key) async {
    final raw = await _read(key);
    if (raw == null) return null;
    try {
      final decoded = jsonDecode(raw);
      return decoded is List ? decoded : null;
    } catch (_) {
      return null;
    }
  }

  // ------------------------------------------------------- other profiles

  /// How many other people's profiles are kept. Small on purpose: this is "the few profiles you looked at
  /// recently open offline", not a directory, and every entry is somebody else's PII on this device.
  static const profileCacheCapacity = 20;

  /// A recently viewed profile, keyed by the handle *or* user id it was opened with.
  Future<Map<String, dynamic>?> readCachedProfile(String handleOrId) async {
    final cache = await _readProfileCache();
    final key = handleOrId.toLowerCase();
    for (final entry in cache) {
      if (entry['key'] == key) {
        final profile = entry['profile'];
        return profile is Map<String, dynamic> ? profile : null;
      }
    }
    return null;
  }

  /// Stores a profile as most recently used, evicting the least recently used beyond the capacity.
  ///
  /// A least-recently-*used* order rather than insertion order, so a profile somebody keeps returning to is
  /// the one that survives. The whole list is one secure-store value: a key per profile would leave no
  /// cheap way to enumerate and evict them, and twenty small profiles is a few kilobytes.
  Future<void> writeCachedProfile(String handleOrId, Map<String, dynamic> profile) =>
      _serialProfiles(() async {
        final key = handleOrId.toLowerCase();
        final cache = await _readProfileCache();
        final next = [
          {'key': key, 'profile': profile},
          ...cache.where((entry) => entry['key'] != key),
        ].take(profileCacheCapacity).toList(growable: false);
        await _storage.write(key: _profileCacheKey, value: jsonEncode(next));
      });

  /// Drops one cached profile — used when the person turns out to be blocked or gone.
  Future<void> forgetCachedProfile(String handleOrId) => _serialProfiles(() async {
        final key = handleOrId.toLowerCase();
        final cache = await _readProfileCache();
        final next = cache.where((entry) => entry['key'] != key).toList(growable: false);
        if (next.length == cache.length) return;
        await _storage.write(key: _profileCacheKey, value: jsonEncode(next));
      });

  /// The LRU is one value rewritten whole, so two writes in flight would each read the old list and the
  /// second would silently drop the first's entry — which is exactly what writing a profile under both its
  /// handle and its id does. Chaining them makes each read see the previous write.
  Future<void> _profileQueue = Future.value();

  Future<void> _serialProfiles(Future<void> Function() operation) {
    final next = _profileQueue.then((_) => operation());
    _profileQueue = next.catchError((Object _) {});
    return next;
  }

  Future<List<Map<String, dynamic>>> _readProfileCache() async {
    final raw = await _read(_profileCacheKey);
    if (raw == null) return const [];
    try {
      final decoded = jsonDecode(raw);
      if (decoded is! List) return const [];
      return decoded.whereType<Map<String, dynamic>>().toList(growable: false);
    } catch (_) {
      return const [];
    }
  }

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
    await _storage.delete(key: _profileCacheKey);
    await _storage.delete(key: _inboxKey);
    await _storage.delete(key: _notificationsKey);
    for (final name in const ['home', 'following', 'friends', 'communities']) {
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
