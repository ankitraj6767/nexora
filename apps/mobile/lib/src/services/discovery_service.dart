import '../core/api_client.dart';
import '../core/api_exception.dart';
import '../core/local_store.dart';
import '../models/bookmark.dart';
import '../models/cursor_page.dart';
import '../models/event.dart';
import '../models/post.dart';
import '../models/search.dart';

/// A clear only confirms the copies for which an actual operation succeeded.
enum RecentSearchClearOutcome {
  confirmed,
  localOnly,
  serverOnly,
  unconfirmed,
  retired,
}

/// Search, trending and recommendations — everything on the Discover surface.
class DiscoveryService {
  DiscoveryService(this._api, this._store, this._viewerId);

  final NexoraApiClient _api;
  final LocalStore _store;
  final String? Function() _viewerId;

  // ------------------------------------------------------------------ search

  /// Universal search across people, posts, hashtags, communities, pages and events.
  Future<SearchResponse> search(String query, {int limit = 20}) async {
    final json = await _api.get(
      '/api/v1/search',
      query: {'q': query, 'limit': limit},
    );
    return SearchResponse.fromJson(json as Map<String, dynamic>);
  }

  Future<List<SearchResult>> searchUsers(String query, {int limit = 20}) =>
      _results('/api/v1/search/users', query, limit);

  Future<List<SearchResult>> searchHashtags(String query, {int limit = 20}) =>
      _results('/api/v1/search/hashtags', query, limit);

  /// Typeahead. Kept separate from [searchUsers] because it is called per keystroke and the server
  /// answers it from a narrower index.
  Future<List<SearchResult>> suggestUsers(String query, {int limit = 8}) =>
      _results('/api/v1/search/users/suggest', query, limit);

  /// Explicit current-session handle suggestions for sensitive selection.
  /// Never adopt a bare/aliased result or anonymously fall back.
  Future<List<SearchResult>> suggestUsersExact(
    String query, {
    int limit = 10,
  }) async {
    final owner = _viewerId(),
        generation = _api.sessionGeneration,
        epoch = _api.credentialEpoch;
    final q = query.trim();
    if (owner == null ||
        !_api.hasSession ||
        q.length < 2 ||
        q.length > 200 ||
        limit < 1 ||
        limit > 10) {
      throw const FormatException('Invalid current user suggestions');
    }
    var complete = false;
    final raw = await _api.readExactSession(
      '/api/v1/search/users/suggest?q=${Uri.encodeQueryComponent(q)}&limit=$limit',
      fresh: true,
      onHeaders: (headers) {
        final h = {
          for (final e in headers.entries) e.key.toLowerCase(): e.value,
        };
        final type = h['content-type'];
        complete =
            type != null &&
            !type.contains(',') &&
            type.split(';').first.trim().toLowerCase() == 'application/json' &&
            !h.containsKey('content-range') &&
            !h.containsKey('x-next-cursor');
      },
    );
    if (!complete ||
        owner != _viewerId() ||
        generation != _api.sessionGeneration ||
        epoch != _api.credentialEpoch ||
        raw is! Map<String, dynamic> ||
        raw['results'] is! List ||
        raw['hasMore'] is! bool ||
        raw['degraded'] is! bool ||
        raw['nextCursor'] != null) {
      throw const FormatException('Unconfirmed current user suggestions');
    }
    final rows = raw['results'] as List;
    if (rows.length > limit) {
      throw const FormatException('Invalid current user suggestion size');
    }
    final ids = <String>{}, items = <SearchResult>[];
    final uuid = RegExp(
      r'^[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$',
    );
    for (final row in rows) {
      if (row is! Map<String, dynamic> ||
          row['type'] != 'USER' ||
          row['id'] is! String ||
          !uuid.hasMatch(row['id'] as String) ||
          !ids.add(row['id'] as String) ||
          row['id'] == owner ||
          row['handle'] is! String ||
          (row['handle'] as String).trim().isEmpty ||
          (row['title'] != null && row['title'] is! String) ||
          row['verified'] is! bool) {
        throw const FormatException('Unconfirmed current user suggestion');
      }
      final title = (row['title'] as String?)?.trim(),
          handle = row['handle'] as String;
      items.add(
        SearchResult(
          kind: 'USER',
          id: row['id'] as String,
          title: title == null || title.isEmpty ? '@$handle' : title,
          handle: handle,
          verified: row['verified'] as bool,
        ),
      );
    }
    return List.unmodifiable(items);
  }

  /// People search with its envelope: `GET /search/users`, or `GET /search/creators` for creator and business
  /// accounts only. Same profile gate and `PROFILE_SEARCHABILITY` either way. One page by design: the response
  /// carries `hasMore` and no cursor.
  Future<SearchResponse> searchPeople(
    String query, {
    bool creatorsOnly = false,
    bool verifiedOnly = false,
    SearchPeopleKind? kind,
    int limit = 20,
  }) async {
    final json = await _api.get(
      creatorsOnly ? '/api/v1/search/creators' : '/api/v1/search/users',
      query: {
        'q': query,
        'limit': limit,
        'verified': verifiedOnly ? true : null,
        'kind': kind?.name,
      },
    );
    // The current native people endpoints are bounded one-page surfaces.
    // Never present an invented "Load more" that would reissue this same
    // request while ignoring an unexpected cursor.
    if (json is! Map<String, dynamic> ||
        json['results'] is! List ||
        (json['results'] as List).any((row) => row is! Map<String, dynamic>) ||
        json['hasMore'] is! bool ||
        json['degraded'] is! bool ||
        json['nextCursor'] != null) {
      throw const FormatException('Unconfirmed people search results');
    }
    return SearchResponse.fromJson(json);
  }

  /// Exact current-owner optional continuation. Only a new first page reads
  /// the capability; a live opaque cursor always stays on its original
  /// additive route. Absence or literal false selects the old bounded route,
  /// but an unavailable/malformed capability is not a silent downgrade.
  Future<SearchResponse> searchPeopleWindow(
    String query, {
    bool creatorsOnly = false,
    bool verifiedOnly = false,
    SearchPeopleKind? kind,
    String? cursor,
    int limit = 20,
    bool Function()? scopeCurrent,
  }) async {
    final owner = _viewerId(),
        epoch = _api.credentialEpoch,
        session = _api.sessionGeneration;
    bool current() =>
        owner != null &&
        owner == _viewerId() &&
        _api.hasSession &&
        epoch == _api.credentialEpoch &&
        session == _api.sessionGeneration &&
        scopeCurrent?.call() != false;
    void requireCurrent() {
      if (!current()) throw const FormatException('People search retired');
    }

    requireCurrent();
    if (cursor == null) {
      final config = await _readPeopleWindowJson('/api/v1/meta/config');
      requireCurrent();
      final capabilities = config['capabilities'];
      if (config.containsKey('capabilities') &&
          capabilities is! Map<String, dynamic>) {
        throw const FormatException('Unconfirmed people search capability');
      }
      final flags = capabilities as Map<String, dynamic>?;
      final enabled = flags?['peopleSearchContinuation'];
      if (flags?.containsKey('peopleSearchContinuation') == true &&
          enabled is! bool) {
        throw const FormatException('Unconfirmed people search capability');
      }
      if (enabled != true) {
        final legacy = await searchPeople(
          query,
          creatorsOnly: creatorsOnly,
          verifiedOnly: verifiedOnly,
          kind: kind,
          limit: limit,
        );
        requireCurrent();
        return legacy;
      }
    } else if (cursor.trim().isEmpty) {
      throw const FormatException('Invalid people search continuation');
    }
    requireCurrent();
    final path = creatorsOnly
        ? '/api/v1/search/creators/page'
        : '/api/v1/search/users/page';
    final params = [
      'q=${Uri.encodeQueryComponent(query)}',
      'limit=$limit',
      if (verifiedOnly) 'verified=true',
      if (kind != null) 'kind=${kind.name}',
      if (cursor != null) 'cursor=${Uri.encodeQueryComponent(cursor)}',
    ].join('&');
    final raw = await _readPeopleWindowJson('$path?$params');
    requireCurrent();
    final rows = raw['results'], next = raw['nextCursor'];
    final continuation = switch (raw['continuation']) {
      'MORE' => PeopleSearchContinuation.more,
      'EXHAUSTED' => PeopleSearchContinuation.exhausted,
      'RETAINED_LIMIT' => PeopleSearchContinuation.retainedLimit,
      _ => throw const FormatException(
        'Unconfirmed people search continuation',
      ),
    };
    if (rows is! List ||
        rows.length > limit ||
        !raw.containsKey('nextCursor') ||
        (continuation == PeopleSearchContinuation.more
            ? next is! String || next.trim().isEmpty || next == cursor
            : next != null)) {
      throw const FormatException('Unconfirmed people search window');
    }

    final ids = <String>{}, results = <SearchResult>[];
    final uuid = RegExp(
      r'^[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$',
    );
    final handle = RegExp(r'^[a-z0-9][a-z0-9_.]{1,22}[a-z0-9]$');
    for (final row in rows) {
      if (row is! Map<String, dynamic> ||
          row['type'] != 'USER' ||
          row['id'] is! String ||
          !uuid.hasMatch(row['id'] as String) ||
          !ids.add(row['id'] as String) ||
          row['handle'] is! String ||
          !handle.hasMatch(row['handle'] as String) ||
          (row['title'] != null && row['title'] is! String) ||
          (row['snippet'] != null && row['snippet'] is! String) ||
          row['verified'] is! bool ||
          (verifiedOnly && row['verified'] != true) ||
          row['matchedTerms'] is! List ||
          (row['matchedTerms'] as List).any((term) => term is! String) ||
          row['popularity'] is! int ||
          row['mediaKind'] != null ||
          (row['accountKind'] != null &&
              !const ['CREATOR', 'BUSINESS'].contains(row['accountKind'])) ||
          (creatorsOnly && row['accountKind'] == null) ||
          (kind != null && row['accountKind'] != kind.name.toUpperCase())) {
        throw const FormatException('Unconfirmed people search result');
      }
      final currentHandle = row['handle'] as String;
      final title = row['title'] as String?;
      results.add(
        SearchResult(
          kind: 'USER',
          id: row['id'] as String,
          title: title == null || title.trim().isEmpty
              ? '@$currentHandle'
              : title,
          handle: currentHandle,
          verified: row['verified'] as bool,
          snippet: row['snippet'] as String?,
          accountKind: row['accountKind'] as String?,
        ),
      );
    }
    return SearchResponse(
      results: List.unmodifiable(results),
      degraded: false,
      hasMore: continuation == PeopleSearchContinuation.more,
      nextCursor: next as String?,
      peopleContinuation: continuation,
    );
  }

  Future<Map<String, dynamic>> _readPeopleWindowJson(String path) async {
    var whole = false;
    final raw = await _api.readExactSession(
      path,
      fresh: true,
      onHeaders: (headers) {
        final h = {
          for (final e in headers.entries) e.key.toLowerCase(): e.value,
        };
        final type = h['content-type'];
        whole =
            type != null &&
            !type.contains(',') &&
            type.split(';').first.trim().toLowerCase() == 'application/json' &&
            !h.containsKey('content-range') &&
            !h.containsKey('x-next-cursor');
      },
    );
    if (!whole || raw is! Map<String, dynamic>) {
      throw const FormatException('Unconfirmed people search response');
    }
    return raw;
  }

  /// Hashtag search with its envelope, for the search screen's Hashtags tab. One page.
  Future<SearchResponse> searchHashtagResults(
    String query, {
    int limit = 20,
  }) async {
    final json = await _api.get(
      '/api/v1/search/hashtags',
      query: {'q': query, 'limit': limit},
    );
    return SearchResponse.fromJson(json as Map<String, dynamic>);
  }

  /// Post search: `GET /search/posts`. Hits, not posts — each carries the post id, the author's handle and a
  /// matched snippet, and opening one fetches the post through its own gate.
  ///
  /// Filtered server-side ([SearchPostFilters]) and cursor-paged. The cursor is bound to this account, the
  /// query and the filters, so it is only ever passed back with the same three.
  Future<SearchResponse> searchPosts(
    String query, {
    SearchPostFilters filters = SearchPostFilters.none,
    String? cursor,
    int limit = 20,
  }) async {
    final json = await _api.get(
      '/api/v1/search/posts',
      query: {
        'q': query,
        'limit': limit,
        'cursor': cursor,
        ...filters.toQuery(),
      },
    );
    return SearchResponse.fromJson(json as Map<String, dynamic>);
  }

  /// Video search: `GET /search/videos` — posts carrying a video, including short videos through their
  /// companion post. `POST` hits whose `mediaKind` is `VIDEO` or `SHORT_VIDEO`; same gate as post search.
  Future<SearchResponse> searchVideos(
    String query, {
    SearchPostFilters filters = SearchPostFilters.none,
    String? cursor,
    int limit = 20,
  }) async {
    final json = await _api.get(
      '/api/v1/search/videos',
      query: {
        'q': query,
        'limit': limit,
        'cursor': cursor,
        ...filters.toQuery(videos: true),
      },
    );
    return SearchResponse.fromJson(json as Map<String, dynamic>);
  }

  /// Event search: `GET /events/search`, the events module's own search, gated per event (host audience,
  /// blocks, community membership, the invite list). [upcoming] (the default) is scheduled events that have
  /// not ended, soonest first; false includes past events, most recent first.
  Future<CursorPage<Event>> searchEvents(
    String query, {
    bool upcoming = true,
    String? cursor,
    int limit = 20,
  }) async {
    final json = await _api.get(
      '/api/v1/events/search',
      query: {
        'q': query,
        'limit': limit,
        'cursor': cursor,
        'upcoming': upcoming ? null : false,
      },
    );
    if (json is Map<String, dynamic>) {
      return CursorPage.fromJson(json, Event.fromJson);
    }
    return CursorPage.fromArray(json, Event.fromJson);
  }

  /// Trending terms.
  ///
  /// Computed from hashtag usage in public posts counted by distinct **author** — not from the search
  /// log, which is hashed and carries no actor. So this is not "what people searched for".
  Future<List<TrendingTerm>> trending({String? country, int limit = 10}) async {
    final json = await _api.get(
      '/api/v1/search/trending',
      query: {'country': country, 'limit': limit},
    );
    if (json is Map<String, dynamic>) {
      return (json['terms'] as List<dynamic>? ?? const [])
          .whereType<Map<String, dynamic>>()
          .map(TrendingTerm.fromJson)
          .toList(growable: false);
    }
    return const [];
  }

  /// Discover's actual aggregate snapshot. The existing search suggestions
  /// still consume their original terms-only method.
  Future<TrendingSnapshot> trendingSnapshot({int limit = 8}) async {
    final raw = await _api.get(
      '/api/v1/search/trending',
      query: {'limit': limit},
    );
    if (raw is! Map<String, dynamic> ||
        raw['terms'] is! List ||
        (raw['terms'] as List).length > limit) {
      throw const FormatException('Invalid trending snapshot');
    }
    DateTime? instant(Object? value) {
      if (value == null) return null;
      final time = value is String ? DateTime.tryParse(value) : null;
      if (time == null || !time.isUtc) {
        throw const FormatException('Invalid trending time');
      }
      return time;
    }

    final computedAt = instant(raw['computedAt']);
    final terms = <TrendingTerm>[];
    final seen = <String>{};
    for (final row in raw['terms'] as List) {
      if (row is! Map<String, dynamic> ||
          row['term'] is! String ||
          (row['term'] as String).trim().isEmpty ||
          !seen.add(row['term'] as String) ||
          row['volume'] is! int ||
          (row['volume'] as int) < 0 ||
          computedAt == null) {
        throw const FormatException('Invalid trending term');
      }
      final rowTime = instant(row['computedAt']);
      if (rowTime == null) {
        throw const FormatException('Missing trending term time');
      }
      terms.add(
        TrendingTerm(
          term: row['term'] as String,
          volume: row['volume'] as int,
          computedAt: rowTime,
        ),
      );
    }
    return TrendingSnapshot(
      terms: List.unmodifiable(terms),
      computedAt: computedAt,
    );
  }

  // ---------------------------------------------------------- recent searches

  int _recentRevision = 0;
  (String, int, int, Object)? _pendingRecentClear;
  final Map<String, RecentSearchClearOutcome> _recentReviews = {};
  final Set<String> _recentNoFallback = {};

  RecentSearchClearOutcome? get recentClearReview =>
      _api.hasSession ? _recentReviews[_viewerId()] : null;

  /// Own exact current server history, with owner-tagged offline fallback only
  /// when no clear is awaiting review. An explicit review never uses a cache.
  Future<List<String>> recentSearches({bool requireServer = false}) async {
    final viewer = _viewerId();
    if (viewer == null || !_api.hasSession) return const [];
    final session = _api.sessionGeneration,
        epoch = _api.credentialEpoch,
        generation = _store.privatePageGeneration,
        revision = _recentRevision;
    bool current() =>
        _api.hasSession &&
        _viewerId() == viewer &&
        _api.sessionGeneration == session &&
        _api.credentialEpoch == epoch &&
        _store.privatePageGeneration == generation &&
        _recentRevision == revision;
    final clear = _pendingRecentClear;
    if (clear != null &&
        clear.$1 == viewer &&
        clear.$2 == session &&
        clear.$3 == epoch) {
      if (requireServer) throw StateError('History is being cleared');
      return const [];
    }
    if (!requireServer && _recentReviews.containsKey(viewer)) return const [];
    try {
      var whole = false;
      final json = await _api.readExactSession(
        '/api/v1/search/recent',
        fresh: requireServer,
        onHeaders: (headers) {
          final h = {
            for (final entry in headers.entries)
              entry.key.toLowerCase(): entry.value,
          };
          whole =
              h['content-type']?.split(';').first.trim().toLowerCase() ==
                  'application/json' &&
              !h.containsKey('content-range') &&
              !h.containsKey('x-next-cursor');
        },
      );
      if (!current()) return const [];
      if (!whole || json is! List || json.length > 20) {
        throw const FormatException('Unconfirmed search history');
      }
      final terms = <String>[];
      for (final row in json) {
        if (row is! Map<String, dynamic> ||
            row['query'] is! String ||
            (row['query'] as String).isEmpty ||
            row['searchedAt'] is! String ||
            DateTime.tryParse(row['searchedAt'] as String) == null) {
          throw const FormatException('Invalid search history');
        }
        terms.add(row['query'] as String);
      }
      // Reviewing a still nonempty server history does not restore the erased
      // local mirror. A confirmed empty read may safely reconcile both copies.
      if (!_recentReviews.containsKey(viewer) || terms.isEmpty) {
        try {
          await _store.writeRecentSearches(
            terms,
            viewerId: viewer,
            generation: generation,
          );
          if (current()) {
            _recentNoFallback.remove(viewer);
            if (terms.isEmpty) _recentReviews.remove(viewer);
          }
        } catch (_) {
          if (current()) _recentNoFallback.add(viewer);
        }
      }
      return current() ? terms : const [];
    } catch (_) {
      if (!current()) return const [];
      if (requireServer) rethrow;
      if (_recentReviews.containsKey(viewer) ||
          _recentNoFallback.contains(viewer)) {
        return const [];
      }
      final terms = await _store.readRecentSearches(viewerId: viewer);
      return current() ? terms : const [];
    }
  }

  Future<RecentSearchClearOutcome> clearRecentSearches() async {
    final viewer = _viewerId();
    if (viewer == null || !_api.hasSession) {
      return RecentSearchClearOutcome.retired;
    }
    final session = _api.sessionGeneration,
        epoch = _api.credentialEpoch,
        generation = _store.privatePageGeneration;
    final existing = _pendingRecentClear;
    if (existing != null &&
        existing.$1 == viewer &&
        existing.$2 == session &&
        existing.$3 == epoch) {
      return RecentSearchClearOutcome.retired;
    }
    final revision = ++_recentRevision, token = Object();
    _pendingRecentClear = (viewer, session, epoch, token);
    bool current() =>
        _api.hasSession &&
        _viewerId() == viewer &&
        _api.sessionGeneration == session &&
        _api.credentialEpoch == epoch &&
        _store.privatePageGeneration == generation &&
        _recentRevision == revision;
    var local = false, remote = false;
    _recentNoFallback.add(viewer);
    try {
      try {
        await _store.writeRecentSearches(
          const [],
          viewerId: viewer,
          generation: generation,
        );
        local = _store.privatePageGeneration == generation;
      } catch (_) {
        // Still attempt the independently requested server clear, if current.
      }
      if (current()) {
        try {
          remote = await _api.deleteExactSessionNoContent(
            '/api/v1/search/recent',
            requireEmptyBody: true,
          );
        } catch (_) {
          // An ambiguous or rejected outcome is not a confirmed server clear.
        }
      }
      final outcome = local && remote
          ? RecentSearchClearOutcome.confirmed
          : local
          ? RecentSearchClearOutcome.localOnly
          : remote
          ? RecentSearchClearOutcome.serverOnly
          : RecentSearchClearOutcome.unconfirmed;
      if (_recentRevision == revision) {
        if (current() && outcome == RecentSearchClearOutcome.confirmed) {
          _recentReviews.remove(viewer);
          _recentNoFallback.remove(viewer);
        } else {
          _recentReviews[viewer] = current()
              ? outcome
              : local
              ? RecentSearchClearOutcome.localOnly
              : RecentSearchClearOutcome.unconfirmed;
        }
      }
      return current() ? outcome : RecentSearchClearOutcome.retired;
    } finally {
      if (identical(_pendingRecentClear?.$4, token)) _pendingRecentClear = null;
    }
  }

  // ------------------------------------------------------- recommendations

  Future<List<Recommendation>> people({int limit = 10}) =>
      _recommendations('/api/v1/recommendations/people', limit);

  Future<List<Recommendation>> creators({int limit = 10}) =>
      _recommendations('/api/v1/recommendations/creators', limit);

  Future<List<Recommendation>> communities({int limit = 10}) =>
      _recommendations('/api/v1/recommendations/communities', limit);

  Future<List<Recommendation>> shortVideos({int limit = 10}) =>
      _recommendations('/api/v1/recommendations/short-videos', limit);

  static final _recommendationId = RegExp(
    r'^[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$',
  );
  static const _recommendationDomains = {
    'PEOPLE',
    'COMMUNITIES',
    'CREATORS',
    'POSTS',
    'SHORT_VIDEOS',
    'TOPICS',
  };

  /// The current privately filtered suggestion set. A fetch may record SHOWN
  /// on the server; do not use it as proof a prior dismissal was committed.
  Future<List<Recommendation>> currentPeople({int limit = 10}) =>
      _currentRecommendations('PEOPLE', 'people', limit);
  Future<List<Recommendation>> currentCommunities({int limit = 6}) =>
      _currentRecommendations('COMMUNITIES', 'communities', limit);

  Future<List<Recommendation>> _currentRecommendations(
    String domain,
    String path,
    int limit,
  ) async {
    final viewer = _viewerId(),
        session = _api.sessionGeneration,
        epoch = _api.credentialEpoch;
    bool current() =>
        viewer != null &&
        _api.hasSession &&
        viewer == _viewerId() &&
        session == _api.sessionGeneration &&
        epoch == _api.credentialEpoch;
    if (!current()) throw StateError('Recommendation scope unavailable');
    var whole = false;
    final json = await _api.readExactSession(
      '/api/v1/recommendations/$path?limit=$limit',
      fresh: true,
      onHeaders: (headers) {
        final h = {
          for (final entry in headers.entries)
            entry.key.toLowerCase(): entry.value,
        };
        whole =
            h['content-type']?.split(';').first.trim().toLowerCase() ==
                'application/json' &&
            !h.containsKey('content-range') &&
            !h.containsKey('x-next-cursor');
      },
    );
    if (!current() || !whole || json is! List || json.length > limit) {
      throw const FormatException('Unconfirmed current suggestions');
    }
    final result = <Recommendation>[], ids = <String>{};
    for (final row in json) {
      if (row is! Map<String, dynamic> ||
          row['domain'] != domain ||
          row['candidateId'] is! String ||
          (row['candidateId'] as String).length != 36 ||
          !_recommendationId.hasMatch(row['candidateId'] as String) ||
          !ids.add(row['candidateId'] as String) ||
          row['score'] is! num ||
          !(row['score'] as num).isFinite ||
          (row['reasonCode'] != null && row['reasonCode'] is! String) ||
          (row['reasonDetail'] != null && row['reasonDetail'] is! int) ||
          (row['explainable'] != null && row['explainable'] is! bool)) {
        throw const FormatException('Invalid recommendation');
      }
      result.add(Recommendation.fromJson(row));
    }
    return result;
  }

  Future<void> _recommendationAction(
    String domain,
    String candidateId,
    String action,
  ) async {
    final viewer = _viewerId(),
        session = _api.sessionGeneration,
        epoch = _api.credentialEpoch;
    bool current() =>
        viewer != null &&
        viewer == _viewerId() &&
        _api.hasSession &&
        session == _api.sessionGeneration &&
        epoch == _api.credentialEpoch;
    if (!current() ||
        !_recommendationDomains.contains(domain) ||
        !_recommendationId.hasMatch(candidateId)) {
      throw const FormatException('Recommendation target unavailable');
    }
    final confirmed = await _api.postExactSessionNoContent(
      '/api/v1/recommendations/${Uri.encodeComponent(domain)}/${Uri.encodeComponent(candidateId)}/$action',
    );
    if (!confirmed || !current()) {
      throw ApiException(
        status: 409,
        code: 'RECOMMENDATION_UNCONFIRMED',
        message: 'The recommendation change could not be confirmed.',
      );
    }
  }

  /// Suggestion bookkeeping is independent of an already confirmed action.
  Future<void> acceptRecommendation({
    required String domain,
    required String candidateId,
  }) async {
    try {
      await _recommendationAction(domain, candidateId, 'accept');
    } catch (_) {
      // A confirmed follow remains confirmed; ranking feedback may be unavailable.
    }
  }

  /// Never adopt a local removal from broad HTTP success or an ambiguous outcome.
  Future<void> dismissRecommendation({
    required String domain,
    required String candidateId,
  }) => _recommendationAction(domain, candidateId, 'dismiss');

  // ----------------------------------------------------------- feed signals

  /// Negative feedback on a feed item: `NOT_INTERESTED`, `HIDE_POST`, `HIDE_AUTHOR`.
  ///
  /// These hard filters are applied server-side. Only an exact own 204
  /// confirms the write; ambiguity never removes a card optimistically.
  Future<void> feedSignal(
    String signal, {
    String? postId,
    String? authorId,
  }) async {
    if (!await _api.postExactSessionNoContent(
      '/api/v1/feed/signals/${Uri.encodeComponent(signal)}',
      body: {'postId': ?postId, 'authorId': ?authorId},
    )) {
      throw ApiException(
        status: 409,
        code: 'FEED_ACTION_UNCONFIRMED',
        message:
            'The action could not be confirmed. Refresh the feed before retrying.',
      );
    }
  }

  Future<List<SearchResult>> _results(
    String path,
    String query,
    int limit,
  ) async {
    final json = await _api.get(path, query: {'q': query, 'limit': limit});
    final items = json is List
        ? json
        : (json is Map<String, dynamic>
              ? (json['results'] as List<dynamic>? ??
                    json['items'] as List<dynamic>? ??
                    const [])
              : const []);
    return items
        .whereType<Map<String, dynamic>>()
        .map(SearchResult.fromJson)
        .toList(growable: false);
  }

  Future<List<Recommendation>> _recommendations(String path, int limit) async {
    final json = await _api.get(path, query: {'limit': limit});
    final items = json is List
        ? json
        : (json is Map<String, dynamic>
              ? (json['items'] as List<dynamic>? ?? const [])
              : const []);
    return items
        .whereType<Map<String, dynamic>>()
        .map(Recommendation.fromJson)
        .toList(growable: false);
  }
}

/// Saved posts.
class BookmarkService {
  BookmarkService(this._api);

  final NexoraApiClient _api;

  Future<CursorPage<Post>> list({
    String? collection,
    String? cursor,
    int limit = 20,
  }) async {
    final json = await _api.get(
      '/api/v1/bookmarks',
      query: {'collection': collection, 'cursor': cursor, 'limit': limit},
    );
    if (json is Map<String, dynamic>) {
      return CursorPage.fromJson(json, Post.fromJson);
    }
    return CursorPage.fromArray(json, Post.fromJson);
  }

  /// Exact own signed page. A concurrently unsaved row is explicitly not a
  /// saved item; filter only that known false state and keep the raw cursor.
  Future<CursorPage<Post>> listExact({
    String? collection,
    String? cursor,
    int limit = 20,
  }) async {
    var complete = false;
    final path = Uri(
      path: '/api/v1/bookmarks',
      queryParameters: {
        'limit': '$limit',
        'collection': ?collection,
        'cursor': ?cursor,
      },
    ).toString();
    final raw = await _api.readExactSession(
      path,
      fresh: true,
      onHeaders: (headers) => complete = _completeCollectionsJson(headers),
    );
    if (!complete ||
        raw is! Map<String, dynamic> ||
        raw['items'] is! List ||
        !raw.containsKey('nextCursor') ||
        !raw.containsKey('totalCount') ||
        raw['totalCount'] != null ||
        (raw['items'] as List).length > limit) {
      throw _savedReadUnconfirmed();
    }
    final next = raw['nextCursor'];
    if (next != null && (next is! String || next.isEmpty || next == cursor)) {
      throw _savedReadUnconfirmed();
    }
    final items = <Post>[];
    final seen = <String>{};
    for (final item in raw['items'] as List) {
      if (item is! Map<String, dynamic> ||
          item['id'] is! String ||
          !_savedPostId.hasMatch(item['id'] as String) ||
          !seen.add((item['id'] as String).toLowerCase()) ||
          item['viewerBookmarked'] is! bool) {
        throw _savedReadUnconfirmed();
      }
      if (item['viewerBookmarked'] == false) continue;
      try {
        items.add(Post.fromJson(item));
      } catch (_) {
        throw _savedReadUnconfirmed();
      }
    }
    return CursorPage(items: items, nextCursor: next as String?);
  }

  static final _savedPostId = RegExp(
    r'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$',
  );
  static ApiException _savedReadUnconfirmed() => ApiException(
    status: 409,
    code: 'SAVED_PAGE_UNCONFIRMED',
    message: 'Could not confirm the current saved items.',
  );

  /// The caller's collections with a count each, including the unlabelled default (name null).
  Future<List<BookmarkCollection>> collections() async {
    final json = await _api.get('/api/v1/bookmarks/collections');
    if (json is List) {
      return json
          .whereType<Map<String, dynamic>>()
          .map(BookmarkCollection.fromJson)
          .toList(growable: false);
    }
    return const [];
  }

  /// Files a post under [collection] — saving it if it was not saved, moving it if it was.
  ///
  /// There is no create or move route: a collection comes into existence by saving into it, and a move is
  /// a re-`PUT` with a different name. Null or blank files it under the default collection.
  Future<BookmarkWriteReceipt> saveTo(String postId, String? collection) async {
    final label = collection?.trim();
    final expected = label == null || label.isEmpty ? null : label;
    var complete = false;
    final raw = await _api.putExactSession(
      '/api/v1/posts/${Uri.encodeComponent(postId)}/bookmark',
      body: {'collection': expected},
      onHeaders: (headers) => complete = _completeCollectionsJson(headers),
    );
    final receipt = complete
        ? BookmarkWriteReceipt.parseExact(
            raw,
            expectedPost: postId,
            expectedCollection: expected,
            preserveExisting: false,
          )
        : null;
    if (receipt == null) {
      throw ApiException(
        status: 409,
        code: 'BOOKMARK_UNCONFIRMED',
        message: 'The collection change could not be confirmed.',
      );
    }
    return receipt;
  }

  /// A positive native receipt says bookmarks moved, not how many now belong to the destination.
  Future<bool> renameCollection({
    required String from,
    required String to,
  }) async {
    if (from.isEmpty || to.isEmpty || from == to) return false;
    var completeJson = false;
    try {
      final result = await _api.postExactSession(
        '/api/v1/bookmarks/collections/rename',
        expectedStatus: 200,
        body: {'from': from, 'to': to},
        onHeaders: (headers) =>
            completeJson = _completeCollectionsJson(headers),
      );
      final moved = result is Map<String, dynamic> ? result['moved'] : null;
      return completeJson && moved is int && moved > 0 && moved <= 2147483647;
    } on ApiException {
      return false;
    } on FormatException {
      return false;
    }
  }

  /// An ordinary current-account read, not a historical rename receipt.
  Future<List<BookmarkCollection>?> checkCurrentCollections() async {
    var completeJson = false;
    try {
      final result = await _api.readExactSession(
        '/api/v1/bookmarks/collections',
        onHeaders: (headers) =>
            completeJson = _completeCollectionsJson(headers),
      );
      if (!completeJson || result is! List || result.length > 51) return null;
      final items = <BookmarkCollection>[];
      final seen = <String?>{};
      for (final row in result) {
        if (row is! Map<String, dynamic>) return null;
        final name = row['name'];
        final isDefault = row['isDefault'];
        final count = row['count'];
        if (isDefault is! bool ||
            count is! int ||
            count <= 0 ||
            (isDefault
                ? name != null
                : name is! String || name.isEmpty || name.length > 60) ||
            !seen.add(name as String?)) {
          return null;
        }
        items.add(
          BookmarkCollection(name: name, count: count, isDefault: isDefault),
        );
      }
      return items;
    } on ApiException {
      return null;
    } on FormatException {
      return null;
    }
  }

  static bool _completeCollectionsJson(Map<String, String> headers) {
    final contentType = headers['content-type'];
    return !headers.containsKey('content-range') &&
        contentType != null &&
        !contentType.contains(',') &&
        contentType.split(';').first.trim().toLowerCase() == 'application/json';
  }

  Future<int> count() async {
    try {
      final json = await _api.get('/api/v1/bookmarks/count');
      // `saved` is the contract's name (BookmarkController.CountResponse).
      if (json is Map<String, dynamic>) {
        return (json['saved'] as num?)?.toInt() ??
            (json['count'] as num?)?.toInt() ??
            0;
      }
    } catch (_) {
      // Non-fatal.
    }
    return 0;
  }
}
