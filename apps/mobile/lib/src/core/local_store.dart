import 'dart:async';
import 'dart:convert';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';

/// Durable local state that is not a credential: the last-known profile, the chosen appearance, the
/// chosen language, and a small LRU of other people's profiles.
///
/// Held in the platform secure store rather than `shared_preferences` for one reason that is worth
/// stating, because on its face it looks like over-engineering: cached profiles contain **other
/// people's content and the user's own PII**, sitting on the device after the app is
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
    : _storage =
          storage ??
          const FlutterSecureStorage(
            aOptions: AndroidOptions(encryptedSharedPreferences: true),
          );

  final FlutterSecureStorage _storage;

  static const _profileKey = 'nx_cached_profile';
  static const _pendingOnboardingKey = 'nx_pending_onboarding_owner';
  Future<void> _onboardingQueue = Future.value();
  static const _themeModeKey = 'nx_theme_mode';
  static const _localeKey = 'nx_locale';
  static const _reduceMotionKey = 'nx_reduce_motion';
  static const _increasedContrastKey = 'nx_increased_contrast';
  static const _showImageDescriptionsKey = 'nx_show_image_descriptions';
  static const _textScaleKey = 'nx_text_scale';
  static const _feedPrefix = 'nx_cached_feed_';
  static const _queueKey = 'nx_mutation_queue';
  static const _draftKey = 'nx_composer_draft';
  static const _storyRepliesKey = 'nx_story_reply_reviews';
  static const _postCreateReviewKey = 'nx_post_create_reviews';
  static const _postContextReviewKey = 'nx_post_context_review_drafts';
  static const _eventReviewKey = 'nx_event_attempt_reviews';
  static const _communityCreateReviewKey = 'nx_community_create_review';
  static const _pageCreateReviewKey = 'nx_page_create_review';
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

  /// Only a registration's own viewer may resume an interrupted local onboarding.
  Future<String?> readPendingOnboarding() async {
    await _onboardingQueue;
    return _read(_pendingOnboardingKey);
  }

  Future<void> writePendingOnboarding(String owner) => _serialOnboarding(
    () => _storage.write(key: _pendingOnboardingKey, value: owner),
  );

  Future<void> clearPendingOnboarding([String? owner]) =>
      _serialOnboarding(() async {
        if (owner == null ||
            await _storage.read(key: _pendingOnboardingKey) == owner) {
          await _storage.delete(key: _pendingOnboardingKey);
        }
      });

  Future<void> _serialOnboarding(Future<void> Function() operation) {
    final next = _onboardingQueue.then((_) => operation());
    _onboardingQueue = next.catchError((Object _) {});
    return next;
  }

  // ------------------------------------------------------------ appearance

  /// One of `system`, `light`, `dark`. Returns null when the user has never chosen, which is
  /// deliberately distinct from having chosen `system` — only the former may be changed by a future
  /// default.
  Future<String?> readThemeMode() => _read(_themeModeKey);

  Future<void> writeThemeMode(String mode) =>
      _storage.write(key: _themeModeKey, value: mode);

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

  /// Device-only presentation preference; false/null follows the platform.
  Future<bool?> readIncreasedContrast() async =>
      switch (await _read(_increasedContrastKey)) {
        'true' => true,
        'false' => false,
        _ => null,
      };

  Future<void> writeIncreasedContrast(bool value) => _storage.write(
    key: _increasedContrastKey,
    value: value ? 'true' : 'false',
  );

  /// Device-only, opt-in display of descriptions already on rendered images.
  Future<bool?> readShowImageDescriptions() async =>
      switch (await _read(_showImageDescriptionsKey)) {
        'true' => true,
        'false' => false,
        _ => null,
      };

  Future<void> writeShowImageDescriptions(bool value) => _storage.write(
    key: _showImageDescriptionsKey,
    value: value ? 'true' : 'false',
  );

  Future<double?> readTextScale() async {
    final raw = await _read(_textScaleKey);
    return raw == null ? null : double.tryParse(raw);
  }

  Future<void> writeTextScale(double value) =>
      _storage.write(key: _textScaleKey, value: value.toString());

  /// One of `off`, `cellular`, `always`; null when never chosen.
  Future<String?> readDataSaver() => _read(_dataSaverKey);

  Future<void> writeDataSaver(String mode) =>
      _storage.write(key: _dataSaverKey, value: mode);

  // ------------------------------------------------------------- analytics

  /// The analytics queue and its identifiers (`AnalyticsService`), as one JSON object.
  ///
  /// Not in [clearSessionScoped]: analytics serializes its own owner-bound state,
  /// retires account-associated events at sign-out and retains only genuine
  /// anonymous pre-session events. A blanket delete here would race it.
  Future<Map<String, dynamic>?> readAnalyticsState() =>
      _readJsonObject(_analyticsKey);

  Future<void> writeAnalyticsState(Map<String, dynamic> state) =>
      _storage.write(key: _analyticsKey, value: jsonEncode(state));

  // ----------------------------------------------------------------- feed

  /// Discards obsolete personalized post snapshots. There is no reader of
  /// them, so storage errors can be retried on a later startup without exposing
  /// content or making authentication wait for any of these independent deletes.
  Future<void> removeLegacyFeedSnapshots() async {
    const feeds = ['home', 'following', 'friends', 'communities', 'discover'];
    await Future.wait(
      feeds.map((name) async {
        try {
          await _storage.delete(key: '$_feedPrefix$name');
        } catch (_) {
          // A platform store can be temporarily unavailable, even at startup.
        }
      }),
    );
  }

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

  Future<Map<String, dynamic>?> readDraft({required String viewerId}) async {
    final data = await _readPrivatePage(_draftKey, viewerId);
    return data is Map<String, dynamic> ? data : null;
  }

  Future<void> writeDraft(
    Map<String, dynamic>? draft, {
    required String viewerId,
    required int generation,
  }) => draft == null
      ? _serialPrivatePages(() async {
          if (generation != _privatePageGeneration || viewerId.isEmpty) return;
          await _storage.delete(key: _draftKey);
        })
      : _writePrivatePage(_draftKey, viewerId, draft, generation);

  /// Context-specific attempted drafts never use the ordinary composer slot.
  /// A failed secure read is unknown, not an empty draft.
  Future<Map<String, dynamic>?> readPostContextReview(
    String contextId, {
    required String viewerId,
  }) async {
    final generation = _privatePageGeneration;
    await _privatePageQueue;
    if (!_privatePagesReadable || generation != _privatePageGeneration) {
      throw StateError('Review unavailable');
    }
    final raw = await _storage.read(key: _postContextReviewKey);
    if (!_privatePagesReadable || generation != _privatePageGeneration) {
      throw StateError('Review retired');
    }
    if (raw == null) return null;
    final envelope = jsonDecode(raw);
    if (envelope is! Map<String, dynamic>) throw const FormatException();
    if (envelope['viewerId'] != viewerId) return null;
    final data = envelope['data'];
    if (data is! Map<String, dynamic>) throw const FormatException();
    final draft = data[contextId];
    if (draft == null) return null;
    if (draft is! Map<String, dynamic> ||
        draft['reviewOnly'] != true ||
        draft['body'] is! String) {
      throw const FormatException();
    }
    return draft;
  }

  Future<void> writePostContextReview(
    String contextId,
    Map<String, dynamic>? draft, {
    required String viewerId,
    required int generation,
  }) => _serialPrivatePages(() async {
    if (!_privatePagesReadable ||
        generation != _privatePageGeneration ||
        viewerId.isEmpty) {
      throw StateError('Review retired');
    }
    final raw = await _storage.read(key: _postContextReviewKey);
    final envelope = raw == null ? null : jsonDecode(raw);
    if (raw != null && envelope is! Map<String, dynamic>) {
      throw const FormatException();
    }
    final existing =
        envelope is Map<String, dynamic> && envelope['viewerId'] == viewerId
        ? envelope['data']
        : null;
    if (existing != null && existing is! Map<String, dynamic>) {
      throw const FormatException();
    }
    if (draft == null && existing == null) return;
    final data = <String, dynamic>{
      if (existing is Map<String, dynamic>) ...existing,
    };
    if (draft == null) {
      data.remove(contextId);
    } else {
      if (data.containsKey(contextId) || data.length >= 50) {
        throw StateError('Review already exists');
      }
      data[contextId] = draft;
    }
    if (generation != _privatePageGeneration) {
      throw StateError('Review retired');
    }
    await _storage.write(
      key: _postContextReviewKey,
      value: jsonEncode({'viewerId': viewerId, 'data': data}),
    );
  });

  /// A single immutable attempted event request per owner and create/edit
  /// context. Secure read failure is unknown; it never permits a second send.
  Future<Map<String, dynamic>?> readEventReview(
    String contextId, {
    required String viewerId,
  }) async {
    final generation = _privatePageGeneration;
    await _privatePageQueue;
    if (!_privatePagesReadable || generation != _privatePageGeneration) {
      throw StateError('Event review unavailable');
    }
    final raw = await _storage.read(key: _eventReviewKey);
    if (!_privatePagesReadable || generation != _privatePageGeneration) {
      throw StateError('Event review retired');
    }
    if (raw == null) return null;
    final envelope = jsonDecode(raw);
    if (envelope is! Map<String, dynamic>) {
      throw const FormatException('Invalid event review');
    }
    if (envelope['viewerId'] != viewerId) return null;
    final data = envelope['data'];
    if (data is! Map<String, dynamic>) {
      throw const FormatException('Invalid event review');
    }
    final entry = data[contextId];
    if (entry == null) return null;
    if (entry is! Map<String, dynamic> ||
        entry['reviewOnly'] != true ||
        entry['attemptId'] is! String ||
        (entry['attemptId'] as String).isEmpty ||
        entry['payload'] is! Map<String, dynamic>) {
      throw const FormatException('Invalid event review entry');
    }
    return entry;
  }

  Future<bool> reserveEventReview(
    String contextId,
    String attemptId,
    Map<String, Object?> payload, {
    required String viewerId,
    required int generation,
  }) async {
    var reserved = false;
    final encoded = jsonEncode(payload);
    if (contextId.isEmpty ||
        contextId.length > 256 ||
        attemptId.isEmpty ||
        attemptId.length > 128 ||
        encoded.length > 16000) {
      return false;
    }
    await _serialPrivatePages(() async {
      if (!_privatePagesReadable ||
          viewerId.isEmpty ||
          generation != _privatePageGeneration) {
        return;
      }
      final raw = await _storage.read(key: _eventReviewKey);
      final envelope = raw == null ? null : jsonDecode(raw);
      if (raw != null && envelope is! Map<String, dynamic>) return;
      final existing =
          envelope is Map<String, dynamic> && envelope['viewerId'] == viewerId
          ? envelope['data']
          : null;
      if (existing != null && existing is! Map<String, dynamic>) return;
      final data = <String, dynamic>{
        if (existing is Map<String, dynamic>) ...existing,
      };
      if (data.containsKey(contextId) ||
          data.length >= 50 ||
          generation != _privatePageGeneration) {
        return;
      }
      data[contextId] = {
        'reviewOnly': true,
        'attemptId': attemptId,
        'payload': jsonDecode(encoded),
      };
      await _storage.write(
        key: _eventReviewKey,
        value: jsonEncode({'viewerId': viewerId, 'data': data}),
      );
      reserved = generation == _privatePageGeneration;
    });
    return reserved;
  }

  /// Retire exactly the local attempt observed by this owner, never a newer
  /// one or a different context/owner. This does not undo any server event.
  Future<bool> clearEventReview(
    String contextId,
    String attemptId, {
    required String viewerId,
    required int generation,
  }) async {
    var cleared = false;
    await _serialPrivatePages(() async {
      if (!_privatePagesReadable ||
          generation != _privatePageGeneration ||
          viewerId.isEmpty) {
        return;
      }
      final raw = await _storage.read(key: _eventReviewKey);
      if (raw == null) {
        cleared = true;
        return;
      }
      final envelope = jsonDecode(raw);
      if (envelope is! Map<String, dynamic> ||
          envelope['viewerId'] != viewerId ||
          envelope['data'] is! Map<String, dynamic>) {
        return;
      }
      final data = Map<String, dynamic>.from(
        envelope['data'] as Map<String, dynamic>,
      );
      final entry = data[contextId];
      if (entry == null) {
        cleared = true;
        return;
      }
      if (entry is! Map<String, dynamic> ||
          entry['attemptId'] != attemptId ||
          generation != _privatePageGeneration) {
        return;
      }
      data.remove(contextId);
      await _storage.write(
        key: _eventReviewKey,
        value: jsonEncode({'viewerId': viewerId, 'data': data}),
      );
      cleared = generation == _privatePageGeneration;
    });
    return cleared;
  }

  /// Single owner-scoped attempted creation drafts, never offline
  /// mutations. An unreadable marker blocks a new dispatch rather than being
  /// mistaken for an empty slot.
  Future<Map<String, dynamic>?> readCommunityCreateReview(String viewerId) =>
      _readCreateReview(_communityCreateReviewKey, viewerId);

  Future<Map<String, dynamic>?> readPageCreateReview(String viewerId) =>
      _readCreateReview(_pageCreateReviewKey, viewerId);

  Future<Map<String, dynamic>?> _readCreateReview(
    String key,
    String viewerId,
  ) async {
    final generation = _privatePageGeneration;
    await _privatePageQueue;
    if (!_privatePagesReadable || generation != _privatePageGeneration) {
      throw StateError('Creation review unavailable');
    }
    final raw = await _storage.read(key: key);
    if (!_privatePagesReadable || generation != _privatePageGeneration) {
      throw StateError('Creation review retired');
    }
    if (raw == null) return null;
    final envelope = jsonDecode(raw);
    if (envelope is! Map<String, dynamic> ||
        envelope['viewerId'] is! String ||
        (envelope['viewerId'] as String).isEmpty) {
      throw const FormatException('Invalid creation review');
    }
    if (envelope['viewerId'] != viewerId) return null;
    if (envelope['reviewOnly'] != true ||
        envelope['attemptId'] is! String ||
        (envelope['attemptId'] as String).isEmpty ||
        envelope['payload'] is! Map<String, dynamic>) {
      throw const FormatException('Invalid creation review');
    }
    return envelope;
  }

  Future<bool> reserveCommunityCreateReview(
    String attemptId,
    Map<String, Object?> payload, {
    required String viewerId,
    required int generation,
  }) => _reserveCreateReview(
    _communityCreateReviewKey,
    attemptId,
    payload,
    viewerId: viewerId,
    generation: generation,
  );

  Future<bool> reservePageCreateReview(
    String attemptId,
    Map<String, Object?> payload, {
    required String viewerId,
    required int generation,
  }) => _reserveCreateReview(
    _pageCreateReviewKey,
    attemptId,
    payload,
    viewerId: viewerId,
    generation: generation,
  );

  Future<bool> _reserveCreateReview(
    String key,
    String attemptId,
    Map<String, Object?> payload, {
    required String viewerId,
    required int generation,
  }) async {
    var reserved = false;
    final encoded = jsonEncode(payload);
    if (attemptId.isEmpty || attemptId.length > 128 || encoded.length > 10000) {
      return false;
    }
    await _serialPrivatePages(() async {
      if (!_privatePagesReadable ||
          viewerId.isEmpty ||
          generation != _privatePageGeneration) {
        return;
      }
      final raw = await _storage.read(key: key);
      final existing = raw == null ? null : jsonDecode(raw);
      if (raw != null &&
          (existing is! Map<String, dynamic> ||
              existing['viewerId'] is! String ||
              (existing['viewerId'] as String).isEmpty)) {
        return;
      }
      if (existing is Map<String, dynamic> &&
          existing['viewerId'] == viewerId) {
        return;
      }
      if (generation != _privatePageGeneration) return;
      await _storage.write(
        key: key,
        value: jsonEncode({
          'viewerId': viewerId,
          'attemptId': attemptId,
          'reviewOnly': true,
          'payload': jsonDecode(encoded),
        }),
      );
      reserved = generation == _privatePageGeneration;
    });
    return reserved;
  }

  Future<bool> clearCommunityCreateReview(
    String attemptId, {
    required String viewerId,
    required int generation,
  }) => _clearCreateReview(
    _communityCreateReviewKey,
    attemptId,
    viewerId: viewerId,
    generation: generation,
  );

  Future<bool> clearPageCreateReview(
    String attemptId, {
    required String viewerId,
    required int generation,
  }) => _clearCreateReview(
    _pageCreateReviewKey,
    attemptId,
    viewerId: viewerId,
    generation: generation,
  );

  Future<bool> _clearCreateReview(
    String key,
    String attemptId, {
    required String viewerId,
    required int generation,
  }) async {
    var cleared = false;
    await _serialPrivatePages(() async {
      if (!_privatePagesReadable ||
          viewerId.isEmpty ||
          generation != _privatePageGeneration) {
        return;
      }
      final raw = await _storage.read(key: key);
      if (raw == null) {
        cleared = true;
        return;
      }
      final existing = jsonDecode(raw);
      if (existing is! Map<String, dynamic> ||
          existing['viewerId'] != viewerId ||
          existing['attemptId'] != attemptId ||
          generation != _privatePageGeneration) {
        return;
      }
      await _storage.delete(key: key);
      cleared = generation == _privatePageGeneration;
    });
    return cleared;
  }

  /// A post response can be lost after the server has accepted the request.
  /// Persist the exact request fingerprint and attempt key before dispatch,
  /// not raw content or a reusable replay instruction.
  Future<bool> reservePostCreateReview(
    String fingerprint,
    String attemptKey, {
    required String viewerId,
    required int generation,
  }) async {
    var reserved = false;
    await _serialPrivatePages(() async {
      if (!_privatePagesReadable ||
          viewerId.isEmpty ||
          generation != _privatePageGeneration) {
        return;
      }
      final raw = await _storage.read(key: _postCreateReviewKey);
      final envelope = raw == null ? null : jsonDecode(raw);
      if (raw != null && envelope is! Map<String, dynamic>) return;
      final existing =
          envelope is Map<String, dynamic> && envelope['viewerId'] == viewerId
          ? envelope['data']
          : null;
      if (existing != null && existing is! Map<String, dynamic>) return;
      final data = <String, dynamic>{
        if (existing is Map<String, dynamic>) ...existing,
      };
      if (data.containsKey(fingerprint) ||
          data.length >= 50 ||
          generation != _privatePageGeneration) {
        return;
      }
      data[fingerprint] = attemptKey;
      await _storage.write(
        key: _postCreateReviewKey,
        value: jsonEncode({'viewerId': viewerId, 'data': data}),
      );
      reserved = generation == _privatePageGeneration;
    });
    return reserved;
  }

  Future<void> clearPostCreateReview(
    String fingerprint,
    String attemptKey, {
    required String viewerId,
    required int generation,
  }) => _serialPrivatePages(() async {
    if (generation != _privatePageGeneration || !_privatePagesReadable) return;
    final envelope = await _readJsonObject(_postCreateReviewKey);
    if (envelope?['viewerId'] != viewerId ||
        envelope?['data'] is! Map<String, dynamic>) {
      return;
    }
    final data = Map<String, dynamic>.from(
      envelope!['data'] as Map<String, dynamic>,
    );
    if (data[fingerprint] != attemptKey ||
        generation != _privatePageGeneration) {
      return;
    }
    data.remove(fingerprint);
    await _storage.write(
      key: _postCreateReviewKey,
      value: jsonEncode({'viewerId': viewerId, 'data': data}),
    );
  });

  /// A story reply has no conversation ID before its first receipt. Keep
  /// attempted text/key per own story locally, never in the automatic outbox.
  Future<Map<String, dynamic>?> readStoryReplyReview(
    String storyId, {
    required String viewerId,
  }) async {
    final generation = _privatePageGeneration;
    await _privatePageQueue;
    if (!_privatePagesReadable || generation != _privatePageGeneration) {
      throw StateError('Review unavailable');
    }
    final raw = await _storage.read(key: _storyRepliesKey);
    if (!_privatePagesReadable || generation != _privatePageGeneration) {
      throw StateError('Review retired');
    }
    if (raw == null) return null;
    final envelope = jsonDecode(raw);
    if (envelope is! Map<String, dynamic>) {
      throw const FormatException('Invalid reply review');
    }
    if (envelope['viewerId'] != viewerId) return null;
    final data = envelope['data'];
    if (data is! Map<String, dynamic>) {
      throw const FormatException('Invalid reply review');
    }
    final row = data[storyId];
    if (row == null) return null;
    if (row is! Map<String, dynamic> ||
        row['body'] is! String ||
        row['clientId'] is! String) {
      throw const FormatException('Invalid reply review');
    }
    return row;
  }

  Future<bool> reserveStoryReplyReview(
    String storyId,
    Map<String, dynamic> attempt, {
    required String viewerId,
    required int generation,
  }) async {
    var reserved = false;
    await _serialPrivatePages(() async {
      if (generation != _privatePageGeneration ||
          viewerId.isEmpty ||
          !_privatePagesReadable) {
        return;
      }
      // A read failure is not proof there was no previous attempt.
      final raw = await _storage.read(key: _storyRepliesKey);
      final envelope = raw == null ? null : jsonDecode(raw);
      if (raw != null && envelope is! Map<String, dynamic>) return;
      final existing =
          envelope is Map<String, dynamic> && envelope['viewerId'] == viewerId
          ? envelope['data']
          : null;
      if (existing != null && existing is! Map<String, dynamic>) return;
      final data = <String, dynamic>{
        if (existing is Map<String, dynamic>) ...existing,
      };
      if (data.containsKey(storyId) ||
          data.length >= 50 ||
          generation != _privatePageGeneration) {
        return;
      }
      data[storyId] = attempt;
      await _storage.write(
        key: _storyRepliesKey,
        value: jsonEncode({'viewerId': viewerId, 'data': data}),
      );
      reserved = generation == _privatePageGeneration;
    });
    return reserved;
  }

  Future<void> clearStoryReplyReview(
    String storyId,
    String clientId, {
    required String viewerId,
    required int generation,
  }) => _serialPrivatePages(() async {
    if (generation != _privatePageGeneration || !_privatePagesReadable) return;
    final envelope = await _readJsonObject(_storyRepliesKey);
    if (envelope?['viewerId'] != viewerId ||
        envelope?['data'] is! Map<String, dynamic>) {
      return;
    }
    final data = Map<String, dynamic>.from(
      envelope!['data'] as Map<String, dynamic>,
    );
    final row = data[storyId];
    if (row is! Map ||
        row['clientId'] != clientId ||
        generation != _privatePageGeneration) {
      return;
    }
    data.remove(storyId);
    await _storage.write(
      key: _storyRepliesKey,
      value: jsonEncode({'viewerId': viewerId, 'data': data}),
    );
  });

  // -------------------------------------------------------- recent searches

  Future<List<String>> readRecentSearches({required String viewerId}) async {
    final data = await _readPrivatePage(_recentSearchKey, viewerId);
    return data is List
        ? data.whereType<String>().toList(growable: false)
        : const [];
  }

  Future<void> writeRecentSearches(
    List<String> queries, {
    required String viewerId,
    required int generation,
  }) => _writePrivatePage(_recentSearchKey, viewerId, queries, generation);

  // ------------------------------------------------ inbox and notifications

  /// Private inbox/activity projections are owner-tagged, never global.
  /// The generation is an in-memory barrier against late writes at sign-out.
  int _privatePageGeneration = 0;
  int get privatePageGeneration => _privatePageGeneration;
  Future<void> _privatePageQueue = Future.value();
  bool _privatePagesReadable = true;

  Future<List<dynamic>?> readCachedInbox({required String viewerId}) async {
    final data = await _readPrivatePage(_inboxKey, viewerId);
    return data is List ? data : null;
  }

  Future<void> writeCachedInbox(
    List<dynamic> conversations, {
    required String viewerId,
    required int generation,
  }) => _writePrivatePage(_inboxKey, viewerId, conversations, generation);

  Future<Map<String, dynamic>?> readCachedNotifications({
    required String viewerId,
  }) async {
    final data = await _readPrivatePage(_notificationsKey, viewerId);
    return data is Map<String, dynamic> ? data : null;
  }

  Future<void> writeCachedNotifications(
    Map<String, dynamic> snapshot, {
    required String viewerId,
    required int generation,
  }) => _writePrivatePage(_notificationsKey, viewerId, snapshot, generation);

  Future<Object?> _readPrivatePage(String key, String viewerId) async {
    final generation = _privatePageGeneration;
    await _privatePageQueue;
    if (!_privatePagesReadable || generation != _privatePageGeneration) {
      return null;
    }
    final envelope = await _readJsonObject(key);
    if (!_privatePagesReadable ||
        generation != _privatePageGeneration ||
        envelope?['viewerId'] != viewerId) {
      return null;
    }
    return envelope?['data'];
  }

  Future<void> _writePrivatePage(
    String key,
    String viewerId,
    Object data,
    int generation,
  ) => _serialPrivatePages(() async {
    if (generation != _privatePageGeneration || viewerId.isEmpty) return;
    await _storage.write(
      key: key,
      value: jsonEncode({'viewerId': viewerId, 'data': data}),
    );
  });

  Future<void> _serialPrivatePages(Future<void> Function() operation) {
    final next = _privatePageQueue.then((_) => operation());
    _privatePageQueue = next.catchError((Object _) {});
    return next;
  }

  Future<void> clearCachedPrivatePages() {
    _privatePageGeneration++;
    return _serialPrivatePages(() async {
      _privatePagesReadable = false;
      var cleared = true;
      for (final key in [
        _inboxKey,
        _notificationsKey,
        _draftKey,
        _recentSearchKey,
        _storyRepliesKey,
        _postCreateReviewKey,
        _postContextReviewKey,
        _eventReviewKey,
        _communityCreateReviewKey,
        _pageCreateReviewKey,
      ]) {
        try {
          await _storage.delete(key: key);
        } catch (_) {
          cleared = false;
        }
      }
      _privatePagesReadable = cleared;
    });
  }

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
  Future<Map<String, dynamic>?> readCachedProfile(
    String handleOrId, {
    String? viewerId,
  }) async {
    final generation = _profileGeneration;
    await _profileQueue;
    if (!_profileCacheReadable || generation != _profileGeneration) return null;
    final cache = await _readProfileCache();
    if (!_profileCacheReadable || generation != _profileGeneration) return null;
    final key = handleOrId.toLowerCase();
    for (final entry in cache) {
      if (entry['key'] == key && entry['viewerId'] == viewerId) {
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
  Future<void> writeCachedProfile(
    String handleOrId,
    Map<String, dynamic> profile, {
    String? viewerId,
  }) => _serialProfiles(() async {
    final key = handleOrId.toLowerCase();
    final cache = await _readProfileCache();
    final next = [
      {'key': key, 'profile': profile, 'viewerId': ?viewerId},
      ...cache.where(
        (entry) => entry['key'] != key || entry['viewerId'] != viewerId,
      ),
    ].take(profileCacheCapacity).toList(growable: false);
    await _storage.write(key: _profileCacheKey, value: jsonEncode(next));
  });

  // Explicit denial, block or session replacement retires reads that began
  // before it, including writes queued by those reads.
  int _profileGeneration = 0;
  int get profileGeneration => _profileGeneration;
  bool _profileCacheReadable = true;

  /// Drop every cached alias of a profile, not only the route that revealed
  /// the denial. A handle lookup and a deep link by user id name the same person.
  Future<void> forgetCachedProfile(String handleOrId) {
    _profileGeneration++;
    return _serialProfiles(() async {
      try {
        final key = handleOrId.toLowerCase();
        final cache = await _readProfileCache(strictRead: true);
        String? field(Map<String, dynamic> entry, String field) {
          final profile = entry['profile'];
          final value = profile is Map<String, dynamic> ? profile[field] : null;
          return value is String ? value.toLowerCase() : null;
        }

        final ids = <String>{key};
        for (final entry in cache) {
          if (entry['key'] == key ||
              field(entry, 'handle') == key ||
              field(entry, 'userId') == key) {
            final id = field(entry, 'userId');
            if (id != null) ids.add(id);
          }
        }
        final next = cache
            .where(
              (entry) =>
                  entry['key'] != key &&
                  field(entry, 'handle') != key &&
                  !ids.contains(field(entry, 'userId')),
            )
            .toList(growable: false);
        if (next.length != cache.length) {
          await _storage.write(key: _profileCacheKey, value: jsonEncode(next));
        }
      } catch (_) {
        // If selective removal is unavailable, prefer losing an offline
        // convenience to retaining a known-denied profile.
        await _eraseProfileCache();
      }
    });
  }

  Future<void> clearCachedProfiles() {
    _profileGeneration++;
    return _serialProfiles(_eraseProfileCache);
  }

  Future<void> _eraseProfileCache() async {
    _profileCacheReadable = false;
    try {
      await _storage.delete(key: _profileCacheKey);
      _profileCacheReadable = true;
    } catch (_) {
      // A failed purge disables offline profile reads for this process.
    }
  }

  /// The LRU is one value rewritten whole, so two writes in flight would each read the old list and the
  /// second would silently drop the first's entry — which is exactly what writing a profile under both its
  /// handle and its id does. Chaining them makes each read see the previous write.
  Future<void> _profileQueue = Future.value();

  Future<void> _serialProfiles(Future<void> Function() operation) {
    final next = _profileQueue.then((_) => operation());
    _profileQueue = next.catchError((Object _) {});
    return next;
  }

  Future<List<Map<String, dynamic>>> _readProfileCache({
    bool strictRead = false,
  }) async {
    final raw = strictRead
        ? await _storage.read(key: _profileCacheKey)
        : await _read(_profileCacheKey);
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
    unawaited(removeLegacyFeedSnapshots());
    await Future.wait([
      clearCachedProfiles(),
      clearCachedPrivatePages(),
      clearPendingOnboarding().catchError((Object _) {}),
    ]);
    await _storage.delete(key: _profileKey);
    await _storage.delete(key: _queueKey);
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
