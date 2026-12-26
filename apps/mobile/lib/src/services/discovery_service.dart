import '../core/api_client.dart';
import '../core/api_exception.dart';
import '../core/local_store.dart';
import '../models/bookmark.dart';
import '../models/cursor_page.dart';
import '../models/event.dart';
import '../models/post.dart';
import '../models/search.dart';

/// Search, trending and recommendations — everything on the Discover surface.
class DiscoveryService {
  DiscoveryService(this._api, this._store, this._viewerId);

  final NexoraApiClient _api;
  final LocalStore _store;
  final String? Function() _viewerId;

  // ------------------------------------------------------------------ search

  /// Universal search across people, posts, hashtags, communities, pages and events.
  Future<SearchResponse> search(String query, {int limit = 20}) async {
    final json = await _api.get('/api/v1/search', query: {'q': query, 'limit': limit});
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

  /// People search with its envelope: `GET /search/users`, or `GET /search/creators` for creator and business
  /// accounts only. Same profile gate and `PROFILE_SEARCHABILITY` either way. One page by design: the response
  /// carries `hasMore` and no cursor.
  Future<SearchResponse> searchPeople(String query,
      {bool creatorsOnly = false, bool verifiedOnly = false, int limit = 20}) async {
    final json = await _api.get(
      creatorsOnly ? '/api/v1/search/creators' : '/api/v1/search/users',
      query: {'q': query, 'limit': limit, 'verified': verifiedOnly ? true : null},
    );
    return SearchResponse.fromJson(json as Map<String, dynamic>);
  }

  /// Hashtag search with its envelope, for the search screen's Hashtags tab. One page.
  Future<SearchResponse> searchHashtagResults(String query, {int limit = 20}) async {
    final json = await _api.get('/api/v1/search/hashtags', query: {'q': query, 'limit': limit});
    return SearchResponse.fromJson(json as Map<String, dynamic>);
  }

  /// Post search: `GET /search/posts`. Hits, not posts — each carries the post id, the author's handle and a
  /// matched snippet, and opening one fetches the post through its own gate.
  ///
  /// Filtered server-side ([SearchPostFilters]) and cursor-paged. The cursor is bound to this account, the
  /// query and the filters, so it is only ever passed back with the same three.
  Future<SearchResponse> searchPosts(String query,
      {SearchPostFilters filters = SearchPostFilters.none, String? cursor, int limit = 20}) async {
    final json = await _api.get('/api/v1/search/posts',
        query: {'q': query, 'limit': limit, 'cursor': cursor, ...filters.toQuery()});
    return SearchResponse.fromJson(json as Map<String, dynamic>);
  }

  /// Video search: `GET /search/videos` — posts carrying a video, including short videos through their
  /// companion post. `POST` hits whose `mediaKind` is `VIDEO` or `SHORT_VIDEO`; same gate as post search.
  Future<SearchResponse> searchVideos(String query,
      {SearchPostFilters filters = SearchPostFilters.none, String? cursor, int limit = 20}) async {
    final json = await _api.get('/api/v1/search/videos',
        query: {'q': query, 'limit': limit, 'cursor': cursor, ...filters.toQuery(videos: true)});
    return SearchResponse.fromJson(json as Map<String, dynamic>);
  }

  /// Event search: `GET /events/search`, the events module's own search, gated per event (host audience,
  /// blocks, community membership, the invite list). [upcoming] (the default) is scheduled events that have
  /// not ended, soonest first; false includes past events, most recent first.
  Future<CursorPage<Event>> searchEvents(String query,
      {bool upcoming = true, String? cursor, int limit = 20}) async {
    final json = await _api.get('/api/v1/events/search', query: {
      'q': query,
      'limit': limit,
      'cursor': cursor,
      'upcoming': upcoming ? null : false,
    });
    if (json is Map<String, dynamic>) return CursorPage.fromJson(json, Event.fromJson);
    return CursorPage.fromArray(json, Event.fromJson);
  }

  /// Trending terms.
  ///
  /// Computed from hashtag usage in public posts counted by distinct **author** — not from the search
  /// log, which is hashed and carries no actor. So this is not "what people searched for".
  Future<List<TrendingTerm>> trending({String? country, int limit = 10}) async {
    final json = await _api.get('/api/v1/search/trending', query: {'country': country, 'limit': limit});
    if (json is Map<String, dynamic>) {
      return (json['terms'] as List<dynamic>? ?? const [])
          .whereType<Map<String, dynamic>>()
          .map(TrendingTerm.fromJson)
          .toList(growable: false);
    }
    return const [];
  }

  // ---------------------------------------------------------- recent searches

  /// The account's own recent searches, from the server.
  ///
  /// Mirrored into [LocalStore] so the search screen has something to show instantly and offline. The
  /// server copy stays authoritative — clearing it clears both.
  Future<List<String>> recentSearches() async {
    final viewer = _viewerId();
    if (viewer == null) return const [];
    final session = _api.sessionGeneration;
    final generation = _store.privatePageGeneration;
    bool current() => _viewerId() == viewer && _api.sessionGeneration == session &&
        _store.privatePageGeneration == generation;
    try {
      final json = await _api.get('/api/v1/search/recent');
      if (!current()) return const [];
      final items = json is List
          ? json
          : (json is Map<String, dynamic> ? (json['items'] as List<dynamic>? ?? const []) : const []);
      final terms = items
          .map((entry) =>
              // `query` is the API's field (SearchService.Recent); `term` is kept for an older payload.
              entry is Map<String, dynamic> ? ((entry['query'] ?? entry['term']) as String? ?? '') : '$entry')
          .where((term) => term.isNotEmpty)
          .toList(growable: false);
      await _store.writeRecentSearches(terms, viewerId: viewer, generation: generation);
      return current() ? terms : const [];
    } catch (_) {
      if (!current()) return const [];
      final terms = await _store.readRecentSearches(viewerId: viewer);
      return current() ? terms : const [];
    }
  }

  Future<void> clearRecentSearches() async {
    final viewer = _viewerId();
    if (viewer == null) return;
    final session = _api.sessionGeneration;
    final generation = _store.privatePageGeneration;
    await _store.writeRecentSearches(const [], viewerId: viewer, generation: generation);
    if (_viewerId() != viewer || _api.sessionGeneration != session ||
        _store.privatePageGeneration != generation) {
      return;
    }
    try {
      await _api.delete('/api/v1/search/recent');
    } catch (_) {
      // The local copy is already gone, which is what the user asked for and can see.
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

  /// Records that a suggestion was acted on, so it stops being suggested.
  Future<void> acceptRecommendation({required String domain, required String candidateId}) async {
    try {
      await _api.post(
          '/api/v1/recommendations/${Uri.encodeComponent(domain)}/${Uri.encodeComponent(candidateId)}/accept');
    } catch (_) {
      // The follow itself already succeeded; this only tidies the candidate set.
    }
  }

  /// Suppresses a suggestion from **future** sets as well as this one.
  ///
  /// That is the difference between "not interested" being a control and being an animation, so unlike
  /// accept this failure is surfaced to the caller.
  Future<void> dismissRecommendation({required String domain, required String candidateId}) =>
      _api.post(
          '/api/v1/recommendations/${Uri.encodeComponent(domain)}/${Uri.encodeComponent(candidateId)}/dismiss');

  // ----------------------------------------------------------- feed signals

  /// Negative feedback on a feed item: `NOT_INTERESTED`, `HIDE_POST`, `HIDE_AUTHOR`.
  ///
  /// These hard filters are applied server-side. Only an exact own 204
  /// confirms the write; ambiguity never removes a card optimistically.
  Future<void> feedSignal(String signal, {String? postId, String? authorId}) async {
    if (!await _api.postExactSessionNoContent(
      '/api/v1/feed/signals/${Uri.encodeComponent(signal)}',
      body: {'postId': ?postId, 'authorId': ?authorId},
    )) {
      throw ApiException(
        status: 409,
        code: 'FEED_ACTION_UNCONFIRMED',
        message: 'The action could not be confirmed. Refresh the feed before retrying.',
      );
    }
  }

  Future<List<SearchResult>> _results(String path, String query, int limit) async {
    final json = await _api.get(path, query: {'q': query, 'limit': limit});
    final items = json is List
        ? json
        : (json is Map<String, dynamic>
            ? (json['results'] as List<dynamic>? ?? json['items'] as List<dynamic>? ?? const [])
            : const []);
    return items.whereType<Map<String, dynamic>>().map(SearchResult.fromJson).toList(growable: false);
  }

  Future<List<Recommendation>> _recommendations(String path, int limit) async {
    final json = await _api.get(path, query: {'limit': limit});
    final items = json is List
        ? json
        : (json is Map<String, dynamic> ? (json['items'] as List<dynamic>? ?? const []) : const []);
    return items.whereType<Map<String, dynamic>>().map(Recommendation.fromJson).toList(growable: false);
  }
}

/// Saved posts.
class BookmarkService {
  BookmarkService(this._api);

  final NexoraApiClient _api;

  Future<CursorPage<Post>> list({String? collection, String? cursor, int limit = 20}) async {
    final json = await _api.get('/api/v1/bookmarks',
        query: {'collection': collection, 'cursor': cursor, 'limit': limit});
    if (json is Map<String, dynamic>) return CursorPage.fromJson(json, Post.fromJson);
    return CursorPage.fromArray(json, Post.fromJson);
  }

  /// Exact own signed page. A concurrently unsaved row is explicitly not a
  /// saved item; filter only that known false state and keep the raw cursor.
  Future<CursorPage<Post>> listExact({String? collection,String? cursor,int limit=20}) async {
    var complete=false;
    final path=Uri(path:'/api/v1/bookmarks',queryParameters:{
      'limit':'$limit','collection':?collection,'cursor':?cursor,
    }).toString();
    final raw=await _api.readExactSession(path,onHeaders:(headers)=>complete=_completeCollectionsJson(headers));
    if (!complete || raw is! Map<String,dynamic> || raw['items'] is! List ||
        !raw.containsKey('nextCursor') || !raw.containsKey('totalCount') || raw['totalCount']!=null ||
        (raw['items'] as List).length>limit) {
      throw _savedReadUnconfirmed();
    }
    final next=raw['nextCursor'];
    if (next!=null && (next is! String || next.isEmpty || next==cursor)) {
      throw _savedReadUnconfirmed();
    }
    final items=<Post>[];
    final seen=<String>{};
    for(final item in raw['items'] as List) {
      if (item is! Map<String,dynamic> || item['id'] is! String ||
          !_savedPostId.hasMatch(item['id'] as String) ||
          !seen.add((item['id'] as String).toLowerCase()) || item['viewerBookmarked'] is! bool) {
        throw _savedReadUnconfirmed();
      }
      if (item['viewerBookmarked']==false) continue;
      try { items.add(Post.fromJson(item)); }
      catch (_) { throw _savedReadUnconfirmed(); }
    }
    return CursorPage(items:items,nextCursor:next as String?);
  }

  static final _savedPostId=RegExp(r'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$');
  static ApiException _savedReadUnconfirmed()=>ApiException(status:409,code:'SAVED_PAGE_UNCONFIRMED',
      message:'Could not confirm the current saved items.');

  /// The caller's collections with a count each, including the unlabelled default (name null).
  Future<List<BookmarkCollection>> collections() async {
    final json = await _api.get('/api/v1/bookmarks/collections');
    if (json is List) {
      return json.whereType<Map<String, dynamic>>().map(BookmarkCollection.fromJson).toList(growable: false);
    }
    return const [];
  }

  /// Files a post under [collection] — saving it if it was not saved, moving it if it was.
  ///
  /// There is no create or move route: a collection comes into existence by saving into it, and a move is
  /// a re-`PUT` with a different name. Null or blank files it under the default collection.
  Future<BookmarkWriteReceipt> saveTo(String postId, String? collection) async {
    final label=collection?.trim();
    final expected=label==null||label.isEmpty?null:label;
    var complete=false;
    final raw=await _api.putExactSession('/api/v1/posts/${Uri.encodeComponent(postId)}/bookmark',
      body:{'collection':expected}, onHeaders:(headers)=>complete=_completeCollectionsJson(headers));
    final receipt=complete?BookmarkWriteReceipt.parseExact(raw,expectedPost:postId,
        expectedCollection:expected,preserveExisting:false):null;
    if (receipt==null) {
      throw ApiException(status:409,code:'BOOKMARK_UNCONFIRMED',
        message:'The collection change could not be confirmed.');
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
          BookmarkCollection(
            name: name,
            count: count,
            isDefault: isDefault,
          ),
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
        return (json['saved'] as num?)?.toInt() ?? (json['count'] as num?)?.toInt() ?? 0;
      }
    } catch (_) {
      // Non-fatal.
    }
    return 0;
  }
}
