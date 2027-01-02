import '../core/api_client.dart';
import '../models/cursor_page.dart';
import '../models/page_profile.dart';

/// Match the server's Java String.trim() exactly. The category is a
/// stored case-sensitive value, not a translated display label or taxonomy.
const int pageCategoryMaxCodeUnits = 48;
String? canonicalPageCategory(String? raw) {
  if (raw == null) return null;
  var start = 0, end = raw.length;
  while (start < end && raw.codeUnitAt(start) <= 0x20) {
    start++;
  }
  while (end > start && raw.codeUnitAt(end - 1) <= 0x20) {
    end--;
  }
  return start == end ? null : raw.substring(start, end);
}

/// Pages: businesses, creators, public figures, organisations and brands.
class PageService {
  PageService(this._api);

  final NexoraApiClient _api;

  Future<CursorPage<PageProfile>> discover({
    String? cursor,
    int limit = 20,
  }) async {
    final json = await _api.get(
      '/api/v1/pages',
      query: {'cursor': cursor, 'limit': limit},
    );
    return _page(json);
  }

  Future<CursorPage<PageProfile>> search(
    String query, {
    String? cursor,
    int limit = 20,
  }) async {
    final json = await _api.get(
      '/api/v1/pages/search',
      query: {'q': query, 'cursor': cursor, 'limit': limit},
    );
    return _page(json);
  }

  /// Pages the caller holds a role on.
  Future<CursorPage<PageProfile>> mine({String? cursor, int limit = 30}) async {
    final json = await _api.get(
      '/api/v1/pages/mine',
      query: {'cursor': cursor, 'limit': limit},
    );
    return _page(json);
  }

  Future<CursorPage<PageProfile>> following({
    String? cursor,
    int limit = 30,
  }) async {
    final json = await _api.get(
      '/api/v1/pages/following',
      query: {'cursor': cursor, 'limit': limit},
    );
    return _page(json);
  }

  /// Exact current-session page projections; the public generic readers above
  /// retain their legacy shape. Search is a bounded bare array.
  Future<CursorPage<PageProfile>> browseExact(
    String owner, {
    required String kind,
    String? query,
    String? category,
    String? cursor,
    int limit = 30,
  }) async {
    final search = kind == 'search', q = query?.trim();
    final canonical = canonicalPageCategory(category);
    if (owner.isEmpty ||
        !const {'discover', 'search', 'mine', 'following'}.contains(kind) ||
        limit < 1 ||
        limit > 50 ||
        (cursor != null && cursor.trim().isEmpty) ||
        (search && (q == null || q.length < 2 || cursor != null)) ||
        (!search && query != null) ||
        (category != null &&
            (kind != 'discover' ||
                canonical == null ||
                canonical.length > pageCategoryMaxCodeUnits))) {
      throw const FormatException('Invalid page browse window');
    }
    var complete = false;
    final path = '/api/v1/pages${kind == 'discover' ? '' : '/$kind'}';
    final queryString = [
      'limit=$limit',
      if (search) 'q=${Uri.encodeQueryComponent(q!)}',
      if (canonical != null) 'category=${Uri.encodeQueryComponent(canonical)}',
      if (cursor != null) 'cursor=${Uri.encodeQueryComponent(cursor)}',
    ].join('&');
    final raw = await _api.readExactSession(
      '$path?$queryString',
      fresh: true,
      onHeaders: (h) => complete = _wholePageJson(h),
    );
    if (!complete) {
      throw const FormatException('Unconfirmed page browse response');
    }
    final List rows;
    String? next;
    if (search) {
      if (raw is! List) throw const FormatException('Unconfirmed page search');
      rows = raw;
    } else {
      if (raw is! Map<String, dynamic> ||
          raw['items'] is! List ||
          !raw.containsKey('nextCursor') ||
          !raw.containsKey('totalCount') ||
          raw['totalCount'] != null) {
        throw const FormatException('Unconfirmed page browse response');
      }
      rows = raw['items'] as List;
      final token = raw['nextCursor'];
      if (token != null &&
          (token is! String || token.trim().isEmpty || token == cursor)) {
        throw const FormatException('Invalid page continuation');
      }
      next = token as String?;
    }
    if (rows.length > limit) {
      throw const FormatException('Invalid page browse window');
    }
    final ids = <String>{};
    final items = <PageProfile>[];
    for (final row in rows) {
      if (row is! Map<String, dynamic> ||
          row['id'] is! String ||
          !_pageCreateId.hasMatch(row['id'] as String) ||
          !ids.add(row['id'] as String)) {
        throw const FormatException('Unconfirmed page browse row');
      }
      final page = _pageReceipt(row, row['id'] as String);
      if (((kind == 'discover' || search) && !page.isPublished) ||
          (kind == 'mine' && page.viewerRole == null) ||
          (kind == 'following' && !page.viewerFollows) ||
          (page.ownerUserId == owner && page.viewerRole != 'ADMIN') ||
          (canonical != null && page.category != canonical)) {
        throw const FormatException('Unconfirmed page list authority');
      }
      items.add(page);
    }
    return CursorPage(items: List.unmodifiable(items), nextCursor: next);
  }

  Future<PageProfile> byId(String pageId) async {
    final json = await _api.get('/api/v1/pages/${Uri.encodeComponent(pageId)}');
    return PageProfile.fromJson(json as Map<String, dynamic>);
  }

  static bool _wholePageJson(Map<String, String> headers) {
    final h = {
      for (final entry in headers.entries) entry.key.toLowerCase(): entry.value,
    };
    final type = h['content-type'];
    return type != null &&
        !type.contains(',') &&
        type.split(';').first.trim().toLowerCase() == 'application/json' &&
        !h.containsKey('content-range') &&
        !h.containsKey('x-next-cursor');
  }

  static PageProfile _pageReceipt(Object? raw, String pageId) {
    if (raw is! Map<String, dynamic> ||
        raw['id'] != pageId ||
        raw['slug'] is! String ||
        (raw['slug'] as String).isEmpty ||
        raw['name'] is! String ||
        (raw['name'] as String).trim().isEmpty ||
        (raw['category'] != null && raw['category'] is! String) ||
        raw['ownerUserId'] is! String ||
        (raw['ownerUserId'] as String).isEmpty ||
        !const {'DRAFT', 'PUBLISHED', 'UNPUBLISHED'}.contains(raw['state']) ||
        raw['followerCount'] is! int ||
        (raw['followerCount'] as int) < 0 ||
        raw['viewerFollows'] is! bool ||
        raw['verified'] is! bool ||
        raw['canPublish'] is! bool ||
        (raw['viewerRole'] != null &&
            !const {
              'ADMIN',
              'EDITOR',
              'ANALYST',
            }.contains(raw['viewerRole'])) ||
        (raw['state'] != 'PUBLISHED' && raw['viewerRole'] == null) ||
        (raw['canPublish'] == true &&
            (raw['state'] != 'PUBLISHED' ||
                !const {'ADMIN', 'EDITOR'}.contains(raw['viewerRole']))) ||
        raw['createdAt'] is! String ||
        DateTime.tryParse(raw['createdAt'] as String) == null) {
      throw const FormatException('Unconfirmed current page');
    }
    return PageProfile.fromJson(raw);
  }

  Future<PageProfile> byIdExact(String pageId) async {
    var complete = false;
    final raw = await _api.readExactSession(
      '/api/v1/pages/${Uri.encodeComponent(pageId)}',
      fresh: true,
      onHeaders: (headers) => complete = _wholePageJson(headers),
    );
    if (!complete) throw const FormatException('Unconfirmed page response');
    return _pageReceipt(raw, pageId);
  }

  /// By slug. A `DRAFT` page answers `404` to non-role-holders, so a not-found result is not evidence
  /// the slug is available.
  Future<PageProfile> bySlug(String slug) async {
    final json = await _api.get(
      '/api/v1/pages/by-slug/${Uri.encodeComponent(slug)}',
    );
    return PageProfile.fromJson(json as Map<String, dynamic>);
  }

  static final _pageCreateId = RegExp(
    r'^[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$',
  );
  static bool validPageCreateDraft(Map<String, Object?> payload) {
    final name = payload['name'],
        slug = payload['slug'],
        description = payload['description'],
        category = payload['category'];
    return payload.keys.every(
          (key) =>
              const {'name', 'slug', 'description', 'category'}.contains(key),
        ) &&
        name is String &&
        name.isNotEmpty &&
        name == name.trim() &&
        name.length <= 120 &&
        slug is String &&
        RegExp(r'^[a-z0-9][a-z0-9_-]{1,58}[a-z0-9]$').hasMatch(slug) &&
        category is String &&
        category.isNotEmpty &&
        category == category.trim() &&
        category.length <= 48 &&
        (description == null ||
            (description is String &&
                description.isNotEmpty &&
                description == description.trim() &&
                description.length <= 2000));
  }

  Future<PageProfile> createExact(
    String owner,
    Map<String, Object?> payload,
  ) async {
    if (owner.isEmpty || !validPageCreateDraft(payload)) {
      throw const FormatException('Invalid page creation draft');
    }
    var complete = false;
    final raw = await _api.postExactSession(
      '/api/v1/pages',
      expectedStatus: 201,
      body: payload,
      onHeaders: (h) => complete = _wholePageJson(h),
    );
    if (!complete ||
        raw is! Map<String, dynamic> ||
        raw['id'] is! String ||
        !_pageCreateId.hasMatch(raw['id'] as String)) {
      throw const FormatException('Unconfirmed page creation receipt');
    }
    final page = _pageReceipt(raw, raw['id'] as String);
    if (page.ownerUserId != owner ||
        !page.isAdmin ||
        !page.isDraft ||
        page.canPublish ||
        page.viewerFollows ||
        page.verified ||
        page.followerCount != 0 ||
        page.name != payload['name'] ||
        page.slug != payload['slug'] ||
        page.description != payload['description'] ||
        page.category != payload['category']) {
      throw const FormatException('Unconfirmed page creation receipt');
    }
    return page;
  }

  /// A freshly read current owned page is not proof that an earlier create committed.
  Future<PageProfile> reviewCreatedSlug(String owner, String slug) async {
    if (owner.isEmpty ||
        !RegExp(r'^[a-z0-9][a-z0-9_-]{1,58}[a-z0-9]$').hasMatch(slug)) {
      throw const FormatException('Invalid page review');
    }
    var complete = false;
    final raw = await _api.readExactSession(
      '/api/v1/pages/by-slug/${Uri.encodeComponent(slug)}',
      fresh: true,
      onHeaders: (h) => complete = _wholePageJson(h),
    );
    if (!complete ||
        raw is! Map<String, dynamic> ||
        raw['id'] is! String ||
        !_pageCreateId.hasMatch(raw['id'] as String)) {
      throw const FormatException('Unconfirmed page review');
    }
    final page = _pageReceipt(raw, raw['id'] as String);
    if (page.slug != slug || page.ownerUserId != owner || !page.isAdmin) {
      throw const FormatException('Unconfirmed current owned page');
    }
    return page;
  }

  Future<PageProfile> create({
    required String name,
    required String slug,
    String? description,
    String? category,
  }) async {
    final json = await _api.post(
      '/api/v1/pages',
      body: {
        'name': name,
        'slug': slug,
        'description': ?description,
        'category': ?category,
      },
    );
    return PageProfile.fromJson(json as Map<String, dynamic>);
  }

  /// Sparse contact/CTA update with the exact current admin PageView receipt.
  Future<PageProfile> updateContacts(
    PageProfile baseline,
    Map<String, Object?> changes,
  ) async {
    const fields = {
      'contactPhone',
      'contactEmail',
      'contactAddress',
      'websiteUrl',
      'ctaType',
      'ctaUrl',
    };
    if (!baseline.isAdmin ||
        changes.isEmpty ||
        changes.entries.any(
          (e) => !fields.contains(e.key) || e.value is! String,
        )) {
      throw const FormatException('Invalid page contact update');
    }
    var complete = false;
    final raw = await _api.patchExactSession(
      '/api/v1/pages/${Uri.encodeComponent(baseline.id)}',
      body: Map<String, Object?>.unmodifiable(changes),
      onHeaders: (headers) => complete = _wholePageJson(headers),
    );
    if (!complete) {
      throw const FormatException('Unconfirmed page contact update');
    }
    final page = _pageReceipt(raw, baseline.id);
    if (!page.isAdmin || page.ownerUserId != baseline.ownerUserId) {
      throw const FormatException('Unconfirmed page contact authority');
    }
    final current = {
      'contactPhone': page.contactPhone,
      'contactEmail': page.contactEmail,
      'contactAddress': page.contactAddress,
      'websiteUrl': page.websiteUrl,
      'ctaType': page.ctaType,
      'ctaUrl': page.ctaUrl,
    };
    for (final entry in changes.entries) {
      final value = (entry.value as String).trim();
      if (current[entry.key] != (value.isEmpty ? null : value)) {
        throw const FormatException('Unconfirmed page contact value');
      }
    }
    if (changes.containsKey('ctaType') &&
        {null, 'CALL', 'EMAIL'}.contains(page.ctaType) &&
        page.ctaUrl != null) {
      throw const FormatException('Unconfirmed page CTA clearing');
    }
    return page;
  }

  Future<void> delete(String pageId) =>
      _api.delete('/api/v1/pages/${Uri.encodeComponent(pageId)}');

  /// Exact selected page state receipt; a timeline read is not its proof.
  Future<PageProfile> setState(String pageId, String state) async {
    if (!const {'DRAFT', 'PUBLISHED', 'UNPUBLISHED'}.contains(state)) {
      throw const FormatException('Invalid page state');
    }
    var complete = false;
    final raw = await _api.postExactSession(
      '/api/v1/pages/${Uri.encodeComponent(pageId)}/state',
      expectedStatus: 200,
      body: {'state': state},
      onHeaders: (headers) => complete = _wholePageJson(headers),
    );
    if (!complete) throw const FormatException('Unconfirmed page state');
    final page = _pageReceipt(raw, pageId);
    if (page.state != state || !page.isAdmin) {
      throw const FormatException('Unconfirmed page state receipt');
    }
    return page;
  }

  Future<PageProfile> follow(String pageId) => _followReceipt(pageId, true);
  Future<PageProfile> unfollow(String pageId) => _followReceipt(pageId, false);

  Future<PageProfile> _followReceipt(String pageId, bool desired) async {
    var complete = false;
    final path = '/api/v1/pages/${Uri.encodeComponent(pageId)}/followers';
    void headers(Map<String, String> h) => complete = _wholePageJson(h);
    final raw = desired
        ? await _api.postExactSession(
            path,
            expectedStatus: 200,
            onHeaders: headers,
          )
        : await _api.deleteExactSessionJson(path, onHeaders: headers);
    if (!complete) throw const FormatException('Unconfirmed page follow');
    final page = _pageReceipt(raw, pageId);
    if (page.viewerFollows != desired) {
      throw const FormatException('Unconfirmed page follow state');
    }
    return page;
  }

  /// Exact current-role insights for a UTC day window; no invented default metrics.
  Future<PageInsights> insights(String pageId, {int days = 30}) async {
    if (days < 1 || days > 90) {
      throw const FormatException('Invalid insights window');
    }
    var complete = false;
    final raw = await _api.readExactSession(
      '/api/v1/pages/${Uri.encodeComponent(pageId)}/insights?days=$days',
      fresh: true,
      onHeaders: (headers) => complete = _wholePageJson(headers),
    );
    if (!complete) throw const FormatException('Unconfirmed insights response');
    final result = PageInsights.fromExact(raw, pageId);
    if (result.to.difference(result.from).inDays != days) {
      throw const FormatException('Unconfirmed insights window');
    }
    return result;
  }

  /// Current authorized, privacy-filtered and bounded roster; absence is not membership proof.
  Future<List<PageMember>> members(String pageId) async {
    var complete = false;
    final raw = await _api.readExactSession(
      '/api/v1/pages/${Uri.encodeComponent(pageId)}/roles',
      fresh: true,
      onHeaders: (headers) => complete = _wholePageJson(headers),
    );
    if (!complete) throw const FormatException('Unconfirmed page roster');
    return PageMember.listExact(raw);
  }

  Future<List<PageMember>> assignRole(
    String pageId, {
    required String userId,
    required String role,
  }) async {
    if (userId.isEmpty ||
        !const {'ADMIN', 'EDITOR', 'ANALYST'}.contains(role)) {
      throw const FormatException('Invalid page role');
    }
    var complete = false;
    final raw = await _api.postExactSession(
      '/api/v1/pages/${Uri.encodeComponent(pageId)}/roles',
      expectedStatus: 200,
      body: {'userId': userId, 'role': role},
      onHeaders: (headers) => complete = _wholePageJson(headers),
    );
    if (!complete) throw const FormatException('Unconfirmed page role change');
    final roster = PageMember.listExact(raw);
    if (!roster.any((row) => row.userId == userId && row.role == role)) {
      throw const FormatException(
        'Selected page role not confirmed in visible roster',
      );
    }
    return roster;
  }

  Future<void> revokeRole(String pageId, String userId) async {
    if (userId.isEmpty ||
        !await _api.deleteExactSessionNoContent(
          '/api/v1/pages/${Uri.encodeComponent(pageId)}/roles/${Uri.encodeComponent(userId)}',
          requireEmptyBody: true,
        )) {
      throw const FormatException('Unconfirmed page role removal');
    }
  }

  /// Current owner deliberately transfers to an existing admin. The old-owner
  /// projection remains ADMIN; only an exact selected new owner confirms transfer.
  Future<PageProfile> transferOwnership(
    PageProfile baseline, {
    required String currentOwner,
    required PageMember target,
  }) async {
    if (!baseline.isAdmin ||
        baseline.ownerUserId != currentOwner ||
        currentOwner.isEmpty ||
        target.role != 'ADMIN' ||
        target.userId == currentOwner ||
        !RegExp(
          r'^[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$',
        ).hasMatch(target.userId)) {
      throw const FormatException('Invalid page ownership transfer');
    }
    var complete = false;
    final raw = await _api.postExactSession(
      '/api/v1/pages/${Uri.encodeComponent(baseline.id)}/owner',
      expectedStatus: 200,
      body: {'newOwnerId': target.userId},
      onHeaders: (headers) => complete = _wholePageJson(headers),
    );
    if (!complete) {
      throw const FormatException('Unconfirmed page ownership transfer');
    }
    final page = _pageReceipt(raw, baseline.id);
    if (!page.isAdmin || page.ownerUserId != target.userId) {
      throw const FormatException('Unconfirmed selected page owner');
    }
    return page;
  }

  /// Exact pending request receipt, separate from the verified badge.
  Future<PageVerificationRequest> requestVerification(
    String pageId, {
    required String owner,
    required List<String> evidence,
  }) async {
    final references = evidence
        .map((row) => row.trim())
        .toList(growable: false);
    if (owner.isEmpty ||
        references.length > 10 ||
        references.any((row) => row.isEmpty || row.length > 500)) {
      throw const FormatException('Invalid verification references');
    }
    var complete = false;
    final raw = await _api.postExactSession(
      '/api/v1/pages/${Uri.encodeComponent(pageId)}/verification',
      expectedStatus: 201,
      body: {'evidence': references},
      onHeaders: (headers) => complete = _wholePageJson(headers),
    );
    if (!complete) {
      throw const FormatException('Unconfirmed verification intake');
    }
    final receipt = PageVerificationRequest.fromExact(raw, pageId);
    if (!receipt.isPending || receipt.requestedBy != owner) {
      throw const FormatException('Unconfirmed verification request standing');
    }
    return receipt;
  }

  /// Current admin-only verification history; no guessed status from a missing reply.
  Future<List<PageVerificationRequest>> verificationHistory(
    String pageId,
  ) async {
    var complete = false;
    final raw = await _api.readExactSession(
      '/api/v1/pages/${Uri.encodeComponent(pageId)}/verification',
      fresh: true,
      onHeaders: (headers) => complete = _wholePageJson(headers),
    );
    if (!complete || raw is! List || raw.length > 20) {
      throw const FormatException('Unconfirmed verification history');
    }
    final result = <PageVerificationRequest>[], ids = <String>{};
    for (final entry in raw) {
      final request = PageVerificationRequest.fromExact(entry, pageId);
      if (!ids.add(request.id)) {
        throw const FormatException('Duplicate verification request');
      }
      result.add(request);
    }
    result.sort((a, b) => b.createdAt.compareTo(a.createdAt));
    return result;
  }

  static CursorPage<PageProfile> _page(Object? json) {
    if (json is Map<String, dynamic>) {
      return CursorPage.fromJson(json, PageProfile.fromJson);
    }
    return CursorPage.fromArray(json, PageProfile.fromJson);
  }
}
