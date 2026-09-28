// Named parameters cannot be private, so the fields are assigned rather than initialised.
// ignore_for_file: prefer_initializing_formals

import 'dart:async';
import 'dart:convert';
import 'dart:math';
import 'dart:ui' as ui;

import 'package:flutter/foundation.dart';

import '../config/environment.dart';
import '../core/api_client.dart';
import '../core/api_exception.dart';
import '../core/connectivity.dart';
import '../core/local_store.dart';
import '../models/settings.dart';

/// The client's reading of the account's analytics consent (`privacy.data.analytics_telemetry`).
///
///  - [granted]: the setting is on.
///  - [denied]: it is off — or it could not be read for a signed-in account and nothing is cached, which
///    fails closed.
///  - [unknown]: nobody is signed in, so there is no account to have consented.
enum AnalyticsConsent { granted, denied, unknown }

/// Client analytics: a durable, consent-gated, batched queue for `POST /api/v1/analytics/events`.
///
/// <h2>Consent</h2>
/// The gate runs *before* anything is queued (`docs/analytics/EVENT_SCHEMA.md` §4): a consent-gated event
/// recorded without a grant is dropped, never buffered, because releasing it on a later grant would be
/// retroactive collection. A denial sends nothing at all, strictly-necessary events included. With nobody
/// signed in only the strictly-necessary bucket is collected — registration and sign-in are exactly the events
/// that happen before an account exists. A `MINOR_13_17` account contributes only the §4.1 subset. The server
/// re-verifies every one of these rules; not sending is simply the stronger control.
///
/// While a signed-in account's consent is being fetched, strictly-necessary events wait in the queue unsent and
/// consent-gated ones are dropped; a denial, once known, empties the queue.
///
/// <h2>Delivery (§5)</h2>
/// Up to 50 events or 15 seconds (100 and 60 seconds on mobile data), flushed on backgrounding. Persisted in the
/// local store, capped at 500 events and 24 hours, oldest dropped first and counted. A failed batch backs off
/// exponentially and each event is discarded after five attempts. Every event carries a UUIDv7 the server
/// deduplicates on, so a retried batch cannot double-count. Batches stay under 32 KiB.
///
/// <h2>What an event carries</h2>
/// The envelope `EventEnvelope.java` accepts: event id, name, schema version, client time, the device's
/// anonymous id (rotated on sign-out), the session id (new on cold start and after 30 minutes idle), and only
/// the documented context fields — platform, app version, locale, network type, metered, screen and the consent
/// hint. Properties are identifiers, enumerations and lengths; call sites never pass content, handles or emails.
/// There is no user id: the server takes that from the session.
class AnalyticsService {
  AnalyticsService({
    required NexoraApiClient api,
    required LocalStore store,
    required NetworkStatus network,
    String Function()? locale,
    bool timers = true,
    DateTime Function()? clock,
    Random? random,
  })  : _api = api,
        _store = store,
        _network = network,
        _locale = locale ?? _platformLocale,
        _timers = timers,
        _clock = clock ?? DateTime.now,
        _random = random ?? Random.secure();

  final NexoraApiClient _api;
  final LocalStore _store;
  final NetworkStatus _network;
  final String Function() _locale;
  final bool _timers;
  final DateTime Function() _clock;
  final Random _random;

  static const _path = '/api/v1/analytics/events';
  static const _maxQueued = 500;
  static const _maxAge = Duration(hours: 24);
  static const _maxAttempts = 5;
  static const _maxBatchBytes = 32 * 1024;
  static const _sessionIdle = Duration(minutes: 30);
  static const _consentSetting = 'privacy.data.analytics_telemetry';
  static const _consentNoticeVersion = 1;

  /// The server's registry (`AnalyticsEventName.java`): each name and whether it needs consent. A name that
  /// is not here is never queued — the server would refuse it as `unregistered_event`.
  static const Map<String, bool> _requiresConsent = {
    'app_opened': false, 'app_backgrounded': true, 'session_started': true, 'session_ended': true,
    'screen_viewed': true, 'error_shown': false, 'offline_detected': false, 'offline_recovered': false,
    'forced_update_shown': false, 'degradation_banner_shown': false,
    'registration_started': false, 'registration_completed': false, 'verification_sent': false,
    'verification_completed': false, 'verification_failed': false, 'login_started': false,
    'login_completed': false, 'login_failed': false, 'mfa_enrolled': false, 'mfa_challenge_completed': false,
    'onboarding_step_viewed': true, 'onboarding_step_completed': true, 'onboarding_step_skipped': true,
    'onboarding_completed': true, 'handle_suggestion_accepted': true, 'contact_discovery_consented': false,
    'contact_discovery_declined': false,
    'feed_viewed': true, 'feed_refreshed': true, 'feed_impression': true, 'feed_paginated': true,
    'post_impression': true, 'post_opened': true, 'post_created': true, 'composer_opened': true,
    'composer_abandoned': true, 'post_edited': true, 'post_deleted': true, 'post_audience_changed': true,
    'reaction_added': true, 'reaction_removed': true, 'comment_created': true, 'share_created': true,
    'bookmark_added': true, 'bookmark_removed': true, 'post_hidden': true, 'post_not_interested': true,
    'author_muted': true, 'negative_feedback': true,
    'media_upload_started': true, 'media_upload_progress': true, 'media_upload_completed': true,
    'media_upload_failed': true, 'media_upload_cancelled': true, 'media_upload_retried': true,
    'media_processing_wait': true, 'media_viewed': true,
    'profile_viewed': true, 'follow_created': true, 'follow_removed': true, 'friend_request_sent': true,
    'friend_request_accepted': true, 'friend_request_declined': true, 'friend_request_cancelled': true,
    'close_friend_added': true, 'close_friend_removed': true, 'user_blocked': false, 'user_unblocked': false,
    'user_muted': true, 'user_restricted': true, 'suggestion_shown': true, 'suggestion_accepted': true,
    'suggestion_dismissed': true,
    'story_tray_viewed': true, 'story_viewed': true, 'story_completed': true, 'story_skipped': true,
    'story_exited': true, 'story_replied': true, 'story_reacted': true, 'story_created': true,
    'video_started': true, 'video_25_percent': true, 'video_50_percent': true, 'video_75_percent': true,
    'video_completed': true, 'video_replayed': true, 'video_skipped': true, 'video_rebuffered': true,
    'follow_after_view': true,
    'conversation_opened': true, 'message_sent': true, 'message_send_failed': false,
    'message_request_received': true, 'message_request_accepted': true, 'message_request_declined': true,
    'typing_indicator_shown': true, 'notification_received': true, 'notification_opened': true,
    'notification_permission_requested': false, 'notification_permission_granted': false,
    'notification_permission_denied': false, 'notification_category_disabled': true,
    'search_performed': true, 'search_result_opened': true, 'search_abandoned': true,
    'community_viewed': true, 'community_joined': true, 'community_left': true, 'community_created': true,
    'community_post_created': true, 'community_moderation_action': true, 'privacy_settings_viewed': false,
    'privacy_setting_changed': false, 'data_export_requested': false, 'data_export_downloaded': false,
    'account_deletion_started': false, 'account_deletion_confirmed': false,
    'account_deletion_cancelled': false, 'report_submitted': false, 'appeal_submitted': false,
    'account_status_viewed': false,
    'perf_app_start': false, 'perf_feed_paint': false, 'perf_frame_drop': false, 'perf_api_latency': false,
    'perf_image_decode': false,
  };

  /// The consent-gated events a consenting 13–17 account may contribute (§4.1). Everything else consent-gated
  /// is withheld for a minor even with consent.
  static const Set<String> _minorEligible = {
    'app_backgrounded', 'session_started', 'session_ended', 'onboarding_step_viewed',
    'onboarding_step_completed', 'onboarding_step_skipped', 'onboarding_completed',
    'handle_suggestion_accepted', 'media_upload_started', 'media_upload_progress', 'media_upload_completed',
    'media_upload_failed', 'media_upload_cancelled', 'media_upload_retried', 'media_processing_wait',
    'notification_category_disabled',
  };

  final List<_Queued> _queue = [];
  AnalyticsConsent _consent = AnalyticsConsent.unknown;
  bool _minor = false;
  bool _signedIn = false;
  bool _consentPending = false;
  String _anonymousId = '';
  String _sessionId = '';
  DateTime _lastActivity = DateTime.fromMillisecondsSinceEpoch(0);
  int _dropped = 0;
  int _failures = 0;
  DateTime? _nextAttemptAt;
  bool _flushing = false;
  int _unpersisted = 0;
  Timer? _flushTimer;
  Timer? _retryTimer;
  Future<void> _writes = Future<void>.value();
  bool _disposed = false;

  AnalyticsConsent get consent => _consent;

  /// How many events have been lost to the queue caps or to retries running out — the "the drop is itself
  /// counted" of §5, so a gap in the data can be told apart from a quiet day.
  int get droppedCount => _dropped;

  @visibleForTesting
  List<Map<String, Object?>> get queued => [for (final item in _queue) item.event];

  @visibleForTesting
  String get anonymousId => _anonymousId;

  @visibleForTesting
  String get sessionId => _sessionId;

  static String _platformLocale() {
    try {
      return ui.PlatformDispatcher.instance.locale.toLanguageTag();
    } catch (_) {
      return 'und';
    }
  }

  // --------------------------------------------------------------------------------------------- lifecycle

  /// Restores the queue, the anonymous id and the last consent reading. Cold start: always a new session.
  Future<void> load() async {
    final state = await _store.readAnalyticsState();
    final now = _clock();
    if (state != null) {
      final id = state['anonymousId'];
      if (id is String && RegExp(r'^an_[0-9a-f]{24}$').hasMatch(id)) _anonymousId = id;
      _consent = AnalyticsConsent.values.firstWhere(
        (value) => value.name == state['consent'],
        orElse: () => AnalyticsConsent.unknown,
      );
      _minor = state['minor'] == true;
      _dropped = state['dropped'] is int ? state['dropped'] as int : 0;
      final saved = state['queue'];
      if (saved is List) {
        for (final entry in saved.whereType<Map<String, dynamic>>()) {
          final queued = _Queued.fromJson(entry);
          if (queued != null && now.difference(queued.queuedAt) < _maxAge) _queue.add(queued);
        }
        _dropped += saved.length - _queue.length;
      }
    }
    if (_anonymousId.isEmpty) _anonymousId = _newAnonymousId();
    _startSession(now);
    _enforceCaps();
    _persist();
  }

  /// The session is signed in: read its consent. Until the answer arrives nothing is sent.
  Future<void> onSignedIn() async {
    _signedIn = true;
    // A reading cached from this account's last session is used as the hint meanwhile (the server
    // re-verifies anyway); only an account with no reading at all waits for the answer.
    _consentPending = _consent == AnalyticsConsent.unknown;
    await refreshConsent();
  }

  /// Signed out: consent-gated events leave with the account, the anonymous id rotates (§1), a new session
  /// begins, and only strictly-necessary events are collected until somebody signs in again.
  void onSignedOut() {
    _signedIn = false;
    _consentPending = false;
    _consent = AnalyticsConsent.unknown;
    _minor = false;
    _queue.removeWhere((item) => _requiresConsent[item.name] ?? true);
    _anonymousId = _newAnonymousId();
    _startSession(_clock());
    _persist();
  }

  /// Fetches `GET /privacy/settings` and applies it. A failure keeps the last reading, or denies when there is
  /// none — never grants.
  Future<void> refreshConsent() async {
    if (!_signedIn) return;
    try {
      final json = await _api.get('/api/v1/privacy/settings');
      applyPrivacySettings(PrivacySettings.fromJson(json as Map<String, dynamic>));
    } catch (_) {
      if (_consent == AnalyticsConsent.unknown) _consent = AnalyticsConsent.denied;
      _settleConsent();
    }
  }

  /// Applies a privacy catalogue the app already has — the privacy screen's answer after a change — so a
  /// withdrawal takes effect before the next event rather than at the next launch.
  void applyPrivacySettings(PrivacySettings settings) {
    final value = settings.byKey(_consentSetting)?.value;
    _consent = value == 'true' ? AnalyticsConsent.granted : AnalyticsConsent.denied;
    _minor = settings.minor;
    _settleConsent();
  }

  void _settleConsent() {
    _consentPending = false;
    if (_consent == AnalyticsConsent.denied) {
      _queue.clear();
    } else {
      _queue.removeWhere((item) => !_mayCollect(item.name));
    }
    _persist();
    if (_queue.isNotEmpty) _scheduleFlush();
  }

  /// The app went to the background: send what there is, and make sure the rest is on disk.
  Future<void> onBackgrounded() async {
    await flush(force: true);
    _persist(force: true);
  }

  /// Back in the foreground. A long absence starts a new session.
  void onResumed() {
    final now = _clock();
    if (now.difference(_lastActivity) >= _sessionIdle) _startSession(now);
    if (_queue.isNotEmpty) unawaited(flush());
  }

  void dispose() {
    _disposed = true;
    _flushTimer?.cancel();
    _retryTimer?.cancel();
    _persist(force: true);
  }

  // ----------------------------------------------------------------------------------------------- record

  /// Records one event. Never throws, never blocks: an event the gate refuses, or a name the server would
  /// refuse, is simply not recorded. Null property values are omitted.
  void record(String name, {Map<String, Object?>? properties}) {
    if (_disposed || !_requiresConsent.containsKey(name) || !_mayCollect(name)) return;
    final now = _clock();
    if (now.difference(_lastActivity) >= _sessionIdle) _startSession(now);
    _lastActivity = now;
    _queue.add(_Queued(
      event: {
        'eventId': _uuidv7(now),
        'name': name,
        'schemaVersion': 1,
        'occurredAt': now.toUtc().toIso8601String(),
        'anonymousId': _anonymousId,
        'sessionId': _sessionId,
        'context': _context(),
        'properties': {
          for (final entry in (properties ?? const <String, Object?>{}).entries)
            if (entry.value != null) entry.key: entry.value,
        },
      },
      queuedAt: now,
    ));
    _enforceCaps();
    _unpersisted += 1;
    if (_unpersisted >= 10) _persist();
    if (_queue.length >= _batchCap) {
      unawaited(flush());
    } else {
      _scheduleFlush();
    }
  }

  bool _mayCollect(String name) {
    if (_consent == AnalyticsConsent.denied) return false;
    final gated = _requiresConsent[name] ?? true;
    if (!gated) return true;
    if (_consent != AnalyticsConsent.granted || _consentPending) return false;
    return !_minor || _minorEligible.contains(name);
  }

  int get _batchCap => _network.isMetered ? 100 : 50;

  Duration get _flushInterval =>
      _network.isMetered ? const Duration(seconds: 60) : const Duration(seconds: 15);

  Map<String, Object?> _context() {
    final context = <String, Object?>{
      'platform': defaultTargetPlatform == TargetPlatform.iOS ? 'ios' : 'android',
      'appVersion': Environment.appVersion,
      'locale': _locale(),
      'networkType': switch (_network.kind) {
        NetworkKind.wifi => 'wifi',
        NetworkKind.cellular => 'cellular',
        NetworkKind.ethernet => 'ethernet',
        NetworkKind.none => 'none',
        NetworkKind.other => 'other',
        NetworkKind.unknown => 'unknown',
      },
      'isMetered': _network.isMetered,
      'consent': {
        'analytics': _consent == AnalyticsConsent.granted,
        'version': _consentNoticeVersion,
      },
    };
    try {
      final views = ui.PlatformDispatcher.instance.views;
      if (views.isNotEmpty) {
        final view = views.first;
        context['screen'] = {
          'width': view.physicalSize.width.round(),
          'height': view.physicalSize.height.round(),
          'density': (view.devicePixelRatio * 100).round() / 100,
        };
      }
    } catch (_) {
      // No view (a background isolate): the screen is simply not reported.
    }
    return context;
  }

  // ------------------------------------------------------------------------------------------------ flush

  /// Sends queued events. Respects the backoff unless [force]d (backgrounding); never throws.
  Future<void> flush({bool force = false}) async {
    _flushTimer?.cancel();
    _flushTimer = null;
    if (_flushing || _queue.isEmpty || _consentPending || _disposed) return;
    final now = _clock();
    if (!force && _nextAttemptAt != null && now.isBefore(_nextAttemptAt!)) return;
    _flushing = true;
    try {
      while (_queue.isNotEmpty && !_consentPending && !_disposed) {
        final batch = _nextBatch();
        final ok = await _send(batch);
        if (!ok) break;
      }
    } finally {
      _flushing = false;
      _persist();
    }
  }

  List<_Queued> _nextBatch() {
    final batch = <_Queued>[];
    var bytes = 16;
    for (final item in _queue) {
      final size = utf8.encode(jsonEncode(item.event)).length + 1;
      if (batch.isNotEmpty && (batch.length >= 100 || bytes + size > _maxBatchBytes)) break;
      batch.add(item);
      bytes += size;
    }
    return batch;
  }

  /// True when the batch left the queue (delivered, or refused for good); false to stop and back off.
  Future<bool> _send(List<_Queued> batch) async {
    try {
      await _api.post(_path, body: {'events': [for (final item in batch) item.event]});
      _queue.removeWhere(batch.contains);
      _failures = 0;
      _nextAttemptAt = null;
      return true;
    } on ApiException catch (error) {
      final transient = error.isNetwork || error.status == 429 || error.status >= 500;
      if (!transient) {
        // A 4xx is a malformed batch, and resending it would only be refused again.
        _queue.removeWhere(batch.contains);
        _dropped += batch.length;
        return true;
      }
    } catch (_) {
      // Anything else is treated like a network failure: kept, and retried later.
    }
    for (final item in batch) {
      item.attempts += 1;
    }
    final exhausted = batch.where((item) => item.attempts >= _maxAttempts).toList();
    _queue.removeWhere(exhausted.contains);
    _dropped += exhausted.length;
    _failures += 1;
    // 2 s, 4 s, 8 s … capped at five minutes, with jitter so a fleet of phones that lost the network together
    // does not come back together.
    final base = min(300, pow(2, _failures).toInt());
    final delay = Duration(milliseconds: (base * 1000 * (0.75 + _random.nextDouble() * 0.5)).round());
    _nextAttemptAt = _clock().add(delay);
    if (_timers) {
      _retryTimer?.cancel();
      _retryTimer = Timer(delay, () => unawaited(flush()));
    }
    return false;
  }

  void _scheduleFlush() {
    if (!_timers || _flushTimer != null || _disposed) return;
    _flushTimer = Timer(_flushInterval, () {
      _flushTimer = null;
      unawaited(flush());
    });
  }

  // ------------------------------------------------------------------------------------------ persistence

  void _enforceCaps() {
    final cutoff = _clock().subtract(_maxAge);
    final before = _queue.length;
    _queue.removeWhere((item) => item.queuedAt.isBefore(cutoff));
    while (_queue.length > _maxQueued) {
      _queue.removeAt(0);
    }
    _dropped += before - _queue.length;
  }

  /// Writes the state, serialised so two writes never interleave. Every tenth event rather than every one:
  /// the secure store is not free, and at most nine events are at risk if the process is killed outright.
  void _persist({bool force = false}) {
    if (_disposed && !force) return;
    _unpersisted = 0;
    final snapshot = <String, dynamic>{
      'v': 1,
      'anonymousId': _anonymousId,
      'consent': _consent.name,
      'minor': _minor,
      'dropped': _dropped,
      'queue': [for (final item in _queue) item.toJson()],
    };
    _writes = _writes.then((_) => _store.writeAnalyticsState(snapshot)).catchError((Object _) {});
  }

  // ------------------------------------------------------------------------------------------------- ids

  void _startSession(DateTime now) {
    _sessionId = _uuidv7(now);
    _lastActivity = now;
  }

  String _newAnonymousId() {
    final bytes = List<int>.generate(12, (_) => _random.nextInt(256));
    return 'an_${bytes.map((byte) => byte.toRadixString(16).padLeft(2, '0')).join()}';
  }

  /// RFC 9562 UUIDv7: 48 bits of Unix milliseconds, version 7, variant 10, the rest random.
  String _uuidv7(DateTime now) {
    final bytes = List<int>.generate(16, (_) => _random.nextInt(256));
    var millis = now.millisecondsSinceEpoch;
    for (var index = 5; index >= 0; index--) {
      bytes[index] = millis & 0xff;
      millis >>= 8;
    }
    bytes[6] = (bytes[6] & 0x0f) | 0x70;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    final hex = bytes.map((byte) => byte.toRadixString(16).padLeft(2, '0')).join();
    return '${hex.substring(0, 8)}-${hex.substring(8, 12)}-${hex.substring(12, 16)}-'
        '${hex.substring(16, 20)}-${hex.substring(20)}';
  }
}

/// One queued event and its delivery bookkeeping.
class _Queued {
  _Queued({required this.event, required this.queuedAt, this.attempts = 0});

  final Map<String, Object?> event;
  final DateTime queuedAt;
  int attempts;

  String get name => event['name'] as String? ?? '';

  Map<String, Object?> toJson() => {
        'event': event,
        'queuedAt': queuedAt.millisecondsSinceEpoch,
        'attempts': attempts,
      };

  static _Queued? fromJson(Map<String, dynamic> json) {
    final event = json['event'];
    final queuedAt = json['queuedAt'];
    if (event is! Map<String, dynamic> || queuedAt is! int || event['name'] is! String) return null;
    return _Queued(
      event: event,
      queuedAt: DateTime.fromMillisecondsSinceEpoch(queuedAt),
      attempts: json['attempts'] is int ? json['attempts'] as int : 0,
    );
  }
}
