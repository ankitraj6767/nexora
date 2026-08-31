import '../core/api_client.dart';
import '../models/cursor_page.dart';
import '../models/page_profile.dart';

/// Pages: businesses, creators, public figures, organisations and brands.
class PageService {
  PageService(this._api);

  final NexoraApiClient _api;

  Future<CursorPage<PageProfile>> discover({String? cursor, int limit = 20}) async {
    final json = await _api.get('/api/v1/pages', query: {'cursor': cursor, 'limit': limit});
    return _page(json);
  }

  Future<CursorPage<PageProfile>> search(String query, {String? cursor, int limit = 20}) async {
    final json =
        await _api.get('/api/v1/pages/search', query: {'q': query, 'cursor': cursor, 'limit': limit});
    return _page(json);
  }

  /// Pages the caller holds a role on.
  Future<CursorPage<PageProfile>> mine({String? cursor, int limit = 30}) async {
    final json = await _api.get('/api/v1/pages/mine', query: {'cursor': cursor, 'limit': limit});
    return _page(json);
  }

  Future<CursorPage<PageProfile>> following({String? cursor, int limit = 30}) async {
    final json = await _api.get('/api/v1/pages/following', query: {'cursor': cursor, 'limit': limit});
    return _page(json);
  }

  Future<PageProfile> byId(String pageId) async {
    final json = await _api.get('/api/v1/pages/${Uri.encodeComponent(pageId)}');
    return PageProfile.fromJson(json as Map<String, dynamic>);
  }

  /// By slug. A `DRAFT` page answers `404` to non-role-holders, so a not-found result is not evidence
  /// the slug is available.
  Future<PageProfile> bySlug(String slug) async {
    final json = await _api.get('/api/v1/pages/by-slug/${Uri.encodeComponent(slug)}');
    return PageProfile.fromJson(json as Map<String, dynamic>);
  }

  Future<PageProfile> create({
    required String name,
    required String slug,
    String? description,
    String? category,
  }) async {
    final json = await _api.post('/api/v1/pages', body: {
      'name': name,
      'slug': slug,
      'description': ?description,
      'category': ?category,
    });
    return PageProfile.fromJson(json as Map<String, dynamic>);
  }

  Future<PageProfile> update(String pageId, Map<String, Object?> changes) async {
    final json = await _api.patch('/api/v1/pages/${Uri.encodeComponent(pageId)}', body: changes);
    return PageProfile.fromJson(json as Map<String, dynamic>);
  }

  Future<void> delete(String pageId) => _api.delete('/api/v1/pages/${Uri.encodeComponent(pageId)}');

  /// Moves a page between `DRAFT` and `PUBLISHED`.
  Future<PageProfile> setState(String pageId, String state) async {
    final json = await _api
        .post('/api/v1/pages/${Uri.encodeComponent(pageId)}/state', body: {'state': state});
    return PageProfile.fromJson(json as Map<String, dynamic>);
  }

  Future<void> follow(String pageId) =>
      _api.post('/api/v1/pages/${Uri.encodeComponent(pageId)}/followers');

  Future<void> unfollow(String pageId) =>
      _api.delete('/api/v1/pages/${Uri.encodeComponent(pageId)}/followers');

  /// Insights. Requires `OWNER`, `EDITOR` or `ANALYST` on the page.
  ///
  /// The view names the metrics it does **not** compute; the UI states those as absent rather than
  /// rendering zeroes, because a zero is a claim.
  Future<PageInsights> insights(String pageId) async {
    final json = await _api.get('/api/v1/pages/${Uri.encodeComponent(pageId)}/insights');
    return PageInsights.fromJson(json as Map<String, dynamic>);
  }

  Future<List<Map<String, dynamic>>> roles(String pageId) async {
    final json = await _api.get('/api/v1/pages/${Uri.encodeComponent(pageId)}/roles');
    final items = json is List
        ? json
        : (json is Map<String, dynamic> ? (json['items'] as List<dynamic>? ?? const []) : const []);
    return items.whereType<Map<String, dynamic>>().toList(growable: false);
  }

  /// Grants a role. `ANALYST` exists so "let the agency see the numbers" does not require handing over
  /// the ability to post.
  Future<void> grantRole(String pageId, {required String userId, required String role}) => _api
      .post('/api/v1/pages/${Uri.encodeComponent(pageId)}/roles', body: {'userId': userId, 'role': role});

  Future<void> revokeRole(String pageId, String userId) => _api.delete(
      '/api/v1/pages/${Uri.encodeComponent(pageId)}/roles/${Uri.encodeComponent(userId)}');

  Future<void> transferOwnership(String pageId, String userId) =>
      _api.post('/api/v1/pages/${Uri.encodeComponent(pageId)}/owner', body: {'userId': userId});

  /// Requests verification. Decided by Trust & Safety on their own controller with a permission no
  /// product role holds, so this only ever *asks*.
  Future<void> requestVerification(String pageId, {String? evidenceUrl, String? note}) => _api.post(
        '/api/v1/pages/${Uri.encodeComponent(pageId)}/verification',
        body: {
          'evidenceUrl': ?evidenceUrl,
          'note': ?note,
        },
      );

  Future<Map<String, dynamic>?> verificationStatus(String pageId) async {
    final json = await _api.get('/api/v1/pages/${Uri.encodeComponent(pageId)}/verification');
    return json is Map<String, dynamic> ? json : null;
  }

  static CursorPage<PageProfile> _page(Object? json) {
    if (json is Map<String, dynamic>) return CursorPage.fromJson(json, PageProfile.fromJson);
    return CursorPage.fromArray(json, PageProfile.fromJson);
  }
}
