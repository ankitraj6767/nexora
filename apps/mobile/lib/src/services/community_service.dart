import '../core/api_client.dart';
import '../core/api_exception.dart';
import '../models/community.dart';
import '../models/cursor_page.dart';
import '../models/event.dart';
import '../util/event_calendar.dart';

/// Communities — which are also groups; there is no second concept.
class CommunityService {
  CommunityService(this._api);

  final NexoraApiClient _api;

  Future<CursorPage<Community>> discover({
    String? category,
    String? cursor,
    int limit = 20,
  }) async {
    final json = await _api.get(
      '/api/v1/communities',
      query: {'category': category, 'cursor': cursor, 'limit': limit},
    );
    return _page(json);
  }

  /// Current directory fallback for onboarding. A failed suggestion read never triggers it.
  Future<CursorPage<Community>> discoverExact({int limit = 6}) async {
    if (limit < 1 || limit > 50) {
      throw const FormatException('Invalid community directory window');
    }
    var complete = false;
    final raw = await _api.readExactSession(
      '/api/v1/communities?limit=$limit',
      fresh: true,
      onHeaders: (headers) => complete = _wholeCommunityJson(headers),
    );
    if (!complete ||
        raw is! Map<String, dynamic> ||
        raw['items'] is! List ||
        (raw['items'] as List).length > limit ||
        !raw.containsKey('nextCursor') ||
        !raw.containsKey('totalCount') ||
        raw['totalCount'] != null) {
      throw const FormatException('Unconfirmed community directory');
    }
    final next = raw['nextCursor'];
    if (next != null && (next is! String || next.trim().isEmpty)) {
      throw const FormatException('Invalid community directory continuation');
    }
    final rows = <Community>[], ids = <String>{};
    for (final entry in raw['items'] as List) {
      if (entry is! Map<String, dynamic> ||
          entry['id'] is! String ||
          (entry['id'] as String).isEmpty ||
          !ids.add(entry['id'] as String)) {
        throw const FormatException('Unconfirmed community directory identity');
      }
      final row = _communityReceipt(entry, entry['id'] as String);
      if (row.visibility == 'PRIVATE') {
        throw const FormatException('Unconfirmed community directory standing');
      }
      rows.add(row);
    }
    return CursorPage<Community>(
      items: List.unmodifiable(rows),
      nextCursor: next as String?,
    );
  }

  /// Current signed-in community browsing. The public generic readers remain
  /// available to their existing callers; this private app projection never
  /// falls back to an anonymous request or caches another owner's membership.
  Future<CursorPage<Community>> browseExact(
    String owner, {
    required bool mine,
    String? cursor,
    String? category,
    int limit = 30,
  }) async {
    if (owner.isEmpty ||
        limit < 1 ||
        limit > 50 ||
        (cursor != null && cursor.trim().isEmpty) ||
        (category != null && (mine || category.trim().isEmpty))) {
      throw const FormatException('Invalid community browse window');
    }
    final query = Uri(
      queryParameters: {
        'limit': '$limit',
        'cursor': ?cursor,
        'category': ?category,
      },
    ).query;
    var complete = false;
    final raw = await _api.readExactSession(
      '/api/v1/communities${mine ? '/mine' : ''}?$query',
      fresh: true,
      onHeaders: (h) => complete = _wholeCommunityJson(h),
    );
    if (!complete ||
        raw is! Map<String, dynamic> ||
        raw['items'] is! List ||
        (raw['items'] as List).length > limit ||
        !raw.containsKey('nextCursor') ||
        !raw.containsKey('totalCount') ||
        raw['totalCount'] != null) {
      throw const FormatException('Unconfirmed community browse page');
    }
    final next = raw['nextCursor'];
    if (next != null &&
        (next is! String || next.trim().isEmpty || next == cursor)) {
      throw const FormatException('Invalid community continuation');
    }
    final rows = _browseRows(raw['items'] as List, owner, mine: mine);
    if (category != null && rows.any((row) => row.category != category)) {
      throw const FormatException('Unconfirmed community category results');
    }
    return CursorPage(items: rows, nextCursor: next as String?);
  }

  /// Actual current search has a bounded bare array, not a cursor envelope.
  Future<CursorPage<Community>> browseSearchExact(
    String owner,
    String query, {
    int limit = 30,
  }) async {
    final q = query.trim();
    if (owner.isEmpty || q.length < 2 || limit < 1 || limit > 50) {
      throw const FormatException('Invalid community search');
    }
    var complete = false;
    final raw = await _api.readExactSession(
      '/api/v1/communities/search?q=${Uri.encodeQueryComponent(q)}&limit=$limit',
      fresh: true,
      onHeaders: (h) => complete = _wholeCommunityJson(h),
    );
    if (!complete || raw is! List || raw.length > limit) {
      throw const FormatException('Unconfirmed community search results');
    }
    return CursorPage(items: _browseRows(raw, owner, mine: false));
  }

  static List<Community> _browseRows(
    List raw,
    String owner, {
    required bool mine,
  }) {
    final rows = <Community>[], ids = <String>{};
    for (final item in raw) {
      if (item is! Map<String, dynamic> ||
          item['id'] is! String ||
          !_ruleUuid.hasMatch(item['id'] as String) ||
          !ids.add(item['id'] as String)) {
        throw const FormatException('Unconfirmed community browse row');
      }
      final row = _communityReceipt(item, item['id'] as String);
      if (row.isOwner != (row.ownerId == owner) ||
          (mine &&
              (!row.isMember ||
                  !row.canRead ||
                  row.viewerBanned ||
                  row.viewerRequestPending)) ||
          (!mine && (row.visibility == 'PRIVATE' || row.quarantined))) {
        throw const FormatException('Unconfirmed community browse standing');
      }
      rows.add(row);
    }
    return List.unmodifiable(rows);
  }

  Future<CursorPage<Community>> search(
    String query, {
    String? cursor,
    int limit = 20,
  }) async {
    final json = await _api.get(
      '/api/v1/communities/search',
      query: {'q': query, 'cursor': cursor, 'limit': limit},
    );
    return _page(json);
  }

  Future<CursorPage<Community>> mine({String? cursor, int limit = 30}) async {
    final json = await _api.get(
      '/api/v1/communities/mine',
      query: {'cursor': cursor, 'limit': limit},
    );
    return _page(json);
  }

  /// A profile's Communities tab: the communities [userId] belongs to, as the caller may see them, newest
  /// membership first. The owner sees all of theirs; anybody else sees public ones and restricted ones they
  /// are also in, never private ones.
  ///
  /// `404` when the profile is not visible to the caller; `403 COMMUNITIES_LIST_PRIVATE` when the profile is
  /// and the owner's setting withholds the tab — which is never an empty page.
  Future<CursorPage<Community>> joinedBy(
    String userId, {
    String? cursor,
    int limit = 20,
  }) async {
    if (userId.isEmpty ||
        limit < 1 ||
        limit > 50 ||
        (cursor != null && cursor.trim().isEmpty)) {
      throw const FormatException('Invalid profile community window');
    }
    var complete = false;
    final raw = await _api.readExactSession(
      '/api/v1/communities/joined-by/${Uri.encodeComponent(userId)}?limit=$limit${cursor == null ? '' : '&cursor=${Uri.encodeQueryComponent(cursor)}'}',
      fresh: true,
      onHeaders: (h) => complete = _wholeCommunityJson(h),
    );
    if (!complete ||
        raw is! Map<String, dynamic> ||
        raw['items'] is! List ||
        (raw['items'] as List).length > limit ||
        !raw.containsKey('nextCursor') ||
        !raw.containsKey('totalCount') ||
        raw['totalCount'] != null) {
      throw const FormatException('Unconfirmed profile communities');
    }
    final next = raw['nextCursor'];
    if (next != null &&
        (next is! String || next.trim().isEmpty || next == cursor)) {
      throw const FormatException('Invalid profile community continuation');
    }
    final rows = <Community>[], ids = <String>{};
    for (final item in raw['items'] as List) {
      if (item is! Map<String, dynamic> ||
          item['id'] is! String ||
          !_ruleUuid.hasMatch(item['id'] as String) ||
          !ids.add(item['id'] as String)) {
        throw const FormatException('Unconfirmed profile community row');
      }
      rows.add(_communityReceipt(item, item['id'] as String));
    }
    return CursorPage(
      items: List.unmodifiable(rows),
      nextCursor: next as String?,
    );
  }

  Future<Community> byId(String communityId) async {
    final json = await _api.get(
      '/api/v1/communities/${Uri.encodeComponent(communityId)}',
    );
    return Community.fromJson(json as Map<String, dynamic>);
  }

  static bool _wholeCommunityJson(Map<String, String> headers) {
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

  Future<Community> byIdExact(String communityId) async {
    var complete = false;
    final raw = await _api.readExactSession(
      '/api/v1/communities/${Uri.encodeComponent(communityId)}',
      fresh: true,
      onHeaders: (headers) => complete = _wholeCommunityJson(headers),
    );
    if (!complete) {
      throw const FormatException('Unconfirmed community response');
    }
    return _communityReceipt(raw, communityId);
  }

  static Community _communityReceipt(Object? raw, String communityId) {
    if (raw is! Map<String, dynamic> ||
        raw['id'] != communityId ||
        raw['name'] is! String ||
        (raw['name'] as String).trim().isEmpty ||
        raw['slug'] is! String ||
        (raw['slug'] as String).isEmpty ||
        raw['ownerId'] is! String ||
        (raw['ownerId'] as String).isEmpty ||
        !const {
          'PUBLIC',
          'RESTRICTED',
          'PRIVATE',
        }.contains(raw['visibility']) ||
        (raw['viewerRole'] != null &&
            !const {
              'MEMBER',
              'MODERATOR',
              'OWNER',
            }.contains(raw['viewerRole'])) ||
        const [
          'memberCount',
          'postCount',
        ].any((key) => raw[key] is! int || (raw[key] as int) < 0) ||
        const [
          'viewerBanned',
          'viewerRequestPending',
          'approvalRequired',
          'postApprovalRequired',
          'memberInviteEnabled',
          'canRead',
          'quarantined',
        ].any((key) => raw[key] is! bool) ||
        raw['createdAt'] is! String ||
        DateTime.tryParse(raw['createdAt'] as String) == null ||
        (raw['visibility'] == 'PRIVATE' &&
            (raw['viewerRole'] == null || raw['viewerBanned'] == true)) ||
        (raw['viewerBanned'] == true &&
            (raw['canRead'] == true || raw['viewerRole'] != null))) {
      throw const FormatException('Unconfirmed community standing');
    }
    return Community.fromJson(raw);
  }

  Future<List<CommunityRule>> rulesExact(String communityId) async {
    var complete = false;
    final raw = await _api.readExactSession(
      '/api/v1/communities/${Uri.encodeComponent(communityId)}/rules',
      fresh: true,
      onHeaders: (headers) => complete = _wholeCommunityJson(headers),
    );
    if (!complete || raw is! List || raw.length > 20) {
      throw const FormatException('Unconfirmed community rules');
    }
    final rows = <CommunityRule>[], seen = <String>{};
    for (final entry in raw) {
      if (entry is! Map<String, dynamic> ||
          entry['id'] is! String ||
          (entry['id'] as String).isEmpty ||
          !seen.add(entry['id'] as String) ||
          entry['sortOrder'] is! int ||
          (entry['sortOrder'] as int) < 0 ||
          entry['title'] is! String ||
          (entry['title'] as String).trim().isEmpty ||
          (entry['description'] != null && entry['description'] is! String)) {
        throw const FormatException('Unconfirmed community rule');
      }
      rows.add(
        CommunityRule(
          id: entry['id'] as String,
          position: entry['sortOrder'] as int,
          title: entry['title'] as String,
          detail: entry['description'] as String?,
        ),
      );
    }
    return List.unmodifiable(rows);
  }

  Future<List<CommunityAnnouncement>> announcementsExact(
    String communityId, {
    int limit = 20,
  }) async {
    var complete = false;
    final raw = await _api.readExactSession(
      '/api/v1/communities/${Uri.encodeComponent(communityId)}/announcements?limit=$limit',
      fresh: true,
      onHeaders: (headers) => complete = _wholeCommunityJson(headers),
    );
    if (!complete || raw is! List || raw.length > limit) {
      throw const FormatException('Unconfirmed community announcements');
    }
    final rows = <CommunityAnnouncement>[], seen = <String>{};
    for (final entry in raw) {
      if (entry is! Map<String, dynamic> ||
          entry['id'] is! String ||
          (entry['id'] as String).isEmpty ||
          !seen.add(entry['id'] as String) ||
          entry['communityId'] != communityId ||
          entry['body'] is! String ||
          (entry['body'] as String).trim().isEmpty ||
          entry['createdAt'] is! String ||
          DateTime.tryParse(entry['createdAt'] as String) == null ||
          entry['createdBy'] is! String ||
          (entry['createdBy'] as String).isEmpty ||
          (entry['createdByHandle'] != null &&
              entry['createdByHandle'] is! String)) {
        throw const FormatException('Unconfirmed community announcement');
      }
      rows.add(
        CommunityAnnouncement(
          id: entry['id'] as String,
          body: entry['body'] as String,
          authorId: entry['createdBy'] as String?,
          authorDisplayName: entry['createdByHandle'] as String?,
          createdAt: DateTime.parse(entry['createdAt'] as String),
        ),
      );
    }
    return List.unmodifiable(rows);
  }

  /// By slug.
  ///
  /// A `PRIVATE` community answers `404` here with the same error code as a slug that was never
  /// registered, so a not-found result is **not** evidence the slug is free.
  Future<Community> bySlug(String slug) async {
    final json = await _api.get(
      '/api/v1/communities/by-slug/${Uri.encodeComponent(slug)}',
    );
    return Community.fromJson(json as Map<String, dynamic>);
  }

  static bool validCommunityCreateDraft(Map<String, Object?> payload) {
    final name = payload['name'],
        slug = payload['slug'],
        description = payload['description'];
    final visibility = payload['visibility'];
    return payload.keys.every(
          (k) => const {
            'name',
            'slug',
            'description',
            'visibility',
            'approvalRequired',
            'postApprovalRequired',
            'memberInviteEnabled',
          }.contains(k),
        ) &&
        name is String &&
        name.isNotEmpty &&
        name == name.trim() &&
        name.length <= 120 &&
        slug is String &&
        RegExp(r'^[a-z0-9][a-z0-9_-]{1,58}[a-z0-9]$').hasMatch(slug) &&
        (description == null ||
            (description is String &&
                description.isNotEmpty &&
                description == description.trim() &&
                description.length <= 2000)) &&
        const {'PUBLIC', 'RESTRICTED', 'PRIVATE'}.contains(visibility) &&
        const [
          'approvalRequired',
          'postApprovalRequired',
          'memberInviteEnabled',
        ].every((k) => payload[k] is bool) &&
        (visibility != 'PRIVATE' || payload['approvalRequired'] == true);
  }

  Future<Community> createExact(
    String owner,
    Map<String, Object?> payload,
  ) async {
    if (owner.isEmpty || !validCommunityCreateDraft(payload)) {
      throw const FormatException('Invalid community creation draft');
    }
    var complete = false;
    final raw = await _api.postExactSession(
      '/api/v1/communities',
      expectedStatus: 201,
      body: payload,
      onHeaders: (h) => complete = _wholeCommunityJson(h),
    );
    if (!complete ||
        raw is! Map<String, dynamic> ||
        raw['id'] is! String ||
        !_ruleUuid.hasMatch(raw['id'] as String)) {
      throw const FormatException('Unconfirmed community creation receipt');
    }
    final row = _communityReceipt(raw, raw['id'] as String);
    if (row.ownerId != owner ||
        !row.isOwner ||
        row.viewerBanned ||
        !row.canRead ||
        row.viewerRequestPending ||
        row.quarantined ||
        row.memberCount != 1 ||
        row.postCount != 0 ||
        row.name != payload['name'] ||
        row.slug != payload['slug'] ||
        row.description != payload['description'] ||
        row.visibility != payload['visibility'] ||
        row.approvalRequired != payload['approvalRequired'] ||
        row.postApprovalRequired != payload['postApprovalRequired'] ||
        row.memberInviteEnabled != payload['memberInviteEnabled'] ||
        row.category != null) {
      throw const FormatException('Unconfirmed community creation receipt');
    }
    return row;
  }

  /// Read only an already known, attempted slug under this current owner.
  /// Missing/lost visibility cannot prove a prior create did not commit.
  Future<Community> reviewCreatedSlug(String owner, String slug) async {
    if (owner.isEmpty ||
        !RegExp(r'^[a-z0-9][a-z0-9_-]{1,58}[a-z0-9]$').hasMatch(slug)) {
      throw const FormatException('Invalid community review');
    }
    var complete = false;
    final raw = await _api.readExactSession(
      '/api/v1/communities/by-slug/${Uri.encodeComponent(slug)}',
      fresh: true,
      onHeaders: (h) => complete = _wholeCommunityJson(h),
    );
    if (!complete ||
        raw is! Map<String, dynamic> ||
        raw['id'] is! String ||
        !_ruleUuid.hasMatch(raw['id'] as String)) {
      throw const FormatException('Unconfirmed community review');
    }
    final row = _communityReceipt(raw, raw['id'] as String);
    if (row.slug != slug ||
        row.ownerId != owner ||
        !row.isOwner ||
        row.viewerBanned ||
        !row.canRead) {
      throw const FormatException('Unconfirmed current owned community');
    }
    return row;
  }

  Future<Community> create({
    required String name,
    required String slug,
    String? description,
    String visibility = 'PUBLIC',
    String? category,
    bool approvalRequired = false,
    bool postApprovalRequired = false,
    bool memberInviteEnabled = true,
  }) async {
    final json = await _api.post(
      '/api/v1/communities',
      body: {
        'name': name,
        'slug': slug,
        'visibility': visibility,
        'approvalRequired': approvalRequired,
        'postApprovalRequired': postApprovalRequired,
        'memberInviteEnabled': memberInviteEnabled,
        'description': ?description,
        'category': ?category,
      },
    );
    return Community.fromJson(json as Map<String, dynamic>);
  }

  Future<Community> update(
    String communityId,
    Map<String, Object?> changes,
  ) async {
    final json = await _api.patch(
      '/api/v1/communities/${Uri.encodeComponent(communityId)}',
      body: changes,
    );
    return Community.fromJson(json as Map<String, dynamic>);
  }

  /// Exact current owner settings receipt. Sparse fields only; never replay.
  Future<Community> updateSettingsExact(
    Community baseline,
    String owner,
    Map<String, Object?> changes,
  ) async {
    if (baseline.ownerId != owner ||
        !baseline.isOwner ||
        baseline.viewerBanned ||
        !baseline.canRead ||
        changes.isEmpty ||
        changes.keys.any(
          (key) => !const {
            'description',
            'visibility',
            'approvalRequired',
            'postApprovalRequired',
            'memberInviteEnabled',
          }.contains(key),
        )) {
      throw const FormatException('Invalid community settings scope');
    }
    final visibility = changes['visibility'] ?? baseline.visibility;
    if (!const {'PUBLIC', 'RESTRICTED', 'PRIVATE'}.contains(visibility) ||
        (changes.containsKey('description') &&
            changes['description'] is! String) ||
        const [
          'approvalRequired',
          'postApprovalRequired',
          'memberInviteEnabled',
        ].any((key) => changes.containsKey(key) && changes[key] is! bool) ||
        (visibility == 'PRIVATE' && changes['approvalRequired'] == false)) {
      throw const FormatException('Invalid community settings changes');
    }
    var complete = false;
    final raw = await _api.patchExactSession(
      '/api/v1/communities/${Uri.encodeComponent(baseline.id)}',
      body: changes,
      onHeaders: (headers) => complete = _wholeCommunityJson(headers),
    );
    if (!complete) {
      throw const FormatException('Unconfirmed community settings response');
    }
    final updated = _communityReceipt(raw, baseline.id);
    final description = changes.containsKey('description')
        ? (changes['description'] as String).trim()
        : baseline.description;
    final approval = visibility == 'PRIVATE'
        ? true
        : changes['approvalRequired'] ?? baseline.approvalRequired;
    if (!updated.isOwner ||
        updated.ownerId != owner ||
        updated.viewerBanned ||
        !updated.canRead ||
        updated.visibility != visibility ||
        updated.description != (description == '' ? null : description) ||
        updated.approvalRequired != approval ||
        updated.postApprovalRequired !=
            (changes['postApprovalRequired'] ??
                baseline.postApprovalRequired) ||
        updated.memberInviteEnabled !=
            (changes['memberInviteEnabled'] ?? baseline.memberInviteEnabled)) {
      throw const FormatException('Unconfirmed community settings receipt');
    }
    return updated;
  }

  Future<void> deleteSettingsExact(String communityId) async {
    if (communityId.isEmpty ||
        !await _api.deleteExactSessionNoContent(
          '/api/v1/communities/${Uri.encodeComponent(communityId)}',
          requireEmptyBody: true,
        )) {
      throw const FormatException('Unconfirmed community deletion');
    }
  }

  Future<void> delete(String communityId) =>
      _api.delete('/api/v1/communities/${Uri.encodeComponent(communityId)}');

  /// Joins, or requests to join when approval is required. Reload rather than assuming which happened.
  Future<void> join(String communityId, {String? message}) => _api.post(
    '/api/v1/communities/${Uri.encodeComponent(communityId)}/join',
    body: message == null ? null : {'message': message},
  );

  /// One deliberate exact admission attempt. A REQUESTED receipt is never a member.
  Future<CommunityJoinOutcome> joinExact(
    String communityId, {
    String? message,
  }) async {
    if (communityId.isEmpty || (message != null && message.length > 500)) {
      throw const FormatException('Invalid community admission');
    }
    var complete = false;
    final raw = await _api.postExactSession(
      '/api/v1/communities/${Uri.encodeComponent(communityId)}/join',
      expectedStatus: 200,
      body: message == null ? null : {'message': message},
      onHeaders: (headers) => complete = _wholeCommunityJson(headers),
    );
    if (!complete || raw is! Map<String, dynamic>) {
      throw const FormatException('Unconfirmed community admission');
    }
    if (raw['state'] == 'JOINED' && raw['requestId'] == null) {
      final community = _communityReceipt(raw['community'], communityId);
      if (community.viewerRole != 'MEMBER' ||
          community.viewerBanned ||
          !community.canRead ||
          community.viewerRequestPending) {
        throw const FormatException('Unconfirmed community membership');
      }
      return CommunityJoinOutcome(
        state: CommunityJoinState.joined,
        community: community,
      );
    }
    final request = raw['requestId'];
    if (raw['state'] == 'REQUESTED' &&
        raw['community'] == null &&
        request is String &&
        request.length == 36 &&
        RegExp(
          r'^[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$',
        ).hasMatch(request)) {
      return CommunityJoinOutcome(
        state: CommunityJoinState.requested,
        requestId: request,
      );
    }
    throw const FormatException('Unconfirmed community admission outcome');
  }

  /// Exact empty current-session removal receipt. A private shell need not be readable afterward.
  Future<void> leaveExact(String communityId) async {
    if (communityId.isEmpty ||
        !await _api.postExactSessionNoContent(
          '/api/v1/communities/${Uri.encodeComponent(communityId)}/leave',
        )) {
      throw const FormatException('Unconfirmed community leave');
    }
  }

  /// Leaves. The owner cannot — ownership must be transferred first, which the server enforces.
  Future<void> leave(String communityId) => _api.post(
    '/api/v1/communities/${Uri.encodeComponent(communityId)}/leave',
  );

  /// Current owner transfer receipt; the old owner becomes a moderator.
  /// The server's locked ACTIVE successor check is authoritative.
  Future<Community> transferOwnershipExact(
    Community baseline,
    String currentOwner,
    CommunityMember target,
  ) async {
    final communityId = baseline.id, targetUserId = target.userId;
    if (communityId.isEmpty ||
        currentOwner.isEmpty ||
        baseline.ownerId != currentOwner ||
        !baseline.isOwner ||
        !baseline.canRead ||
        baseline.viewerBanned ||
        baseline.quarantined ||
        targetUserId == currentOwner ||
        !const {'MEMBER', 'MODERATOR'}.contains(target.role) ||
        target.handle == null ||
        !_ruleUuid.hasMatch(targetUserId)) {
      throw const FormatException('Invalid community ownership transfer');
    }
    var complete = false;
    final raw = await _api.postExactSession(
      '/api/v1/communities/${Uri.encodeComponent(communityId)}/owner',
      expectedStatus: 200,
      body: {'newOwnerId': targetUserId},
      onHeaders: (h) => complete = _wholeCommunityJson(h),
    );
    if (!complete) {
      throw const FormatException('Unconfirmed ownership transfer');
    }
    final row = _communityReceipt(raw, communityId);
    if (row.ownerId != targetUserId ||
        row.viewerRole != 'MODERATOR' ||
        row.viewerBanned ||
        !row.canRead ||
        row.viewerRequestPending ||
        row.quarantined) {
      throw const FormatException('Unconfirmed ownership transfer receipt');
    }
    return row;
  }

  Future<void> transferOwnership(String communityId, String userId) =>
      _api.post(
        '/api/v1/communities/${Uri.encodeComponent(communityId)}/owner',
        body: {'newOwnerId': userId},
      );

  // ------------------------------------------------------------------ members

  Future<CursorPage<CommunityMember>> membersExact(
    String communityId, {
    String? cursor,
    int limit = 30,
  }) async {
    if (communityId.isEmpty ||
        limit < 1 ||
        limit > 50 ||
        (cursor != null && cursor.trim().isEmpty)) {
      throw const FormatException('Invalid community roster window');
    }
    var complete = false;
    final raw = await _api.readExactSession(
      '/api/v1/communities/${Uri.encodeComponent(communityId)}/members?limit=$limit${cursor == null ? '' : '&cursor=${Uri.encodeQueryComponent(cursor)}'}',
      fresh: true,
      onHeaders: (h) => complete = _wholeCommunityJson(h),
    );
    if (!complete ||
        raw is! Map<String, dynamic> ||
        raw['items'] is! List ||
        (raw['items'] as List).length > limit ||
        !raw.containsKey('nextCursor') ||
        raw['totalCount'] is! int ||
        (raw['totalCount'] as int) < 0) {
      throw const FormatException('Unconfirmed community roster');
    }
    final next = raw['nextCursor'];
    if (next != null &&
        (next is! String || next.trim().isEmpty || next == cursor)) {
      throw const FormatException('Invalid roster continuation');
    }
    final rows = <CommunityMember>[], seen = <String>{};
    for (final row in raw['items'] as List) {
      if (row is! Map<String, dynamic> ||
          row['userId'] is! String ||
          !_ruleUuid.hasMatch(row['userId'] as String) ||
          !seen.add(row['userId'] as String) ||
          !const {'OWNER', 'MODERATOR', 'MEMBER'}.contains(row['role']) ||
          (row['handle'] != null && row['handle'] is! String) ||
          (row['displayName'] != null && row['displayName'] is! String) ||
          row['joinedAt'] is! String ||
          DateTime.tryParse(row['joinedAt'] as String)?.isUtc != true) {
        throw const FormatException('Unconfirmed community member');
      }
      rows.add(
        CommunityMember(
          userId: row['userId'] as String,
          handle: (row['handle'] as String?)?.trim().isNotEmpty == true
              ? row['handle'] as String
              : null,
          displayName:
              (row['displayName'] as String?)?.trim().isNotEmpty == true
              ? row['displayName'] as String
              : null,
          role: row['role'] as String,
          joinedAt: DateTime.parse(row['joinedAt'] as String),
        ),
      );
    }
    return CursorPage(
      items: List.unmodifiable(rows),
      nextCursor: next as String?,
    );
  }

  Future<void> setMemberRoleExact(
    String communityId,
    String userId,
    String role,
  ) async {
    if (communityId.isEmpty ||
        !_ruleUuid.hasMatch(userId) ||
        !const {'MEMBER', 'MODERATOR'}.contains(role) ||
        !await _api.putExactSessionNoContent(
          '/api/v1/communities/${Uri.encodeComponent(communityId)}/members/${Uri.encodeComponent(userId)}/role',
          body: {'role': role},
        )) {
      throw const FormatException('Unconfirmed community role change');
    }
  }

  Future<void> removeMemberExact(String communityId, String userId) async {
    if (communityId.isEmpty ||
        !_ruleUuid.hasMatch(userId) ||
        !await _api.deleteExactSessionNoContent(
          '/api/v1/communities/${Uri.encodeComponent(communityId)}/members/${Uri.encodeComponent(userId)}',
          requireEmptyBody: true,
        )) {
      throw const FormatException('Unconfirmed community member removal');
    }
  }

  Future<void> banMemberExact(String communityId, String userId) async {
    if (communityId.isEmpty ||
        !_ruleUuid.hasMatch(userId) ||
        !await _api.postExactSessionNoContent(
          '/api/v1/communities/${Uri.encodeComponent(communityId)}/bans',
          body: {'userId': userId},
        )) {
      throw const FormatException('Unconfirmed community ban');
    }
  }

  Future<CursorPage<CommunityMember>> members(
    String communityId, {
    String? cursor,
    int limit = 30,
  }) async {
    final json = await _api.get(
      '/api/v1/communities/${Uri.encodeComponent(communityId)}/members',
      query: {'cursor': cursor, 'limit': limit},
    );
    if (json is Map<String, dynamic>) {
      return CursorPage.fromJson(json, CommunityMember.fromJson);
    }
    return CursorPage.fromArray(json, CommunityMember.fromJson);
  }

  Future<void> removeMember(String communityId, String memberId) => _api.delete(
    '/api/v1/communities/${Uri.encodeComponent(communityId)}/members/${Uri.encodeComponent(memberId)}',
  );

  Future<void> setMemberRole(
    String communityId,
    String memberId,
    String role,
  ) => _api.put(
    '/api/v1/communities/${Uri.encodeComponent(communityId)}/members/${Uri.encodeComponent(memberId)}/role',
    body: {'role': role},
  );

  // --------------------------------------------------------------------- bans

  /// Bans an account. Removes the membership row in the same transaction — a ban that left somebody
  /// inside would be a label the moderator believes is a control.
  Future<void> ban(
    String communityId,
    String userId, {
    String? reason,
    DateTime? until,
  }) => _api.post(
    '/api/v1/communities/${Uri.encodeComponent(communityId)}/bans',
    body: {
      'userId': userId,
      'reason': ?reason,
      if (until != null) 'expiresAt': until.toUtc().toIso8601String(),
    },
  );

  Future<void> unban(String communityId, String userId) => _api.delete(
    '/api/v1/communities/${Uri.encodeComponent(communityId)}/bans/${Uri.encodeComponent(userId)}',
  );

  Future<List<Map<String, dynamic>>> bans(
    String communityId, {
    int limit = 30,
  }) async {
    final json = await _api.get(
      '/api/v1/communities/${Uri.encodeComponent(communityId)}/bans',
      query: {'limit': limit},
    );
    return _array(json).toList(growable: false);
  }

  // -------------------------------------------------------------------- rules

  Future<List<CommunityRule>> rules(String communityId) async {
    final json = await _api.get(
      '/api/v1/communities/${Uri.encodeComponent(communityId)}/rules',
    );
    return _array(json).map(CommunityRule.fromJson).toList(growable: false);
  }

  static final _ruleUuid = RegExp(
    r'^[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$',
  );

  static CommunityRule _ruleWriteReceipt(
    Object? raw,
    String title,
    String? description, {
    CommunityRule? existing,
    List<CommunityRule> current = const [],
  }) {
    if (raw is! Map<String, dynamic> ||
        raw['id'] is! String ||
        !_ruleUuid.hasMatch(raw['id'] as String) ||
        raw['sortOrder'] is! int ||
        (raw['sortOrder'] as int) < 1 ||
        (raw['sortOrder'] as int) > 32767 ||
        raw['title'] != title ||
        raw['description'] != description ||
        (existing != null &&
            (raw['id'] != existing.id ||
                raw['sortOrder'] != existing.position)) ||
        (existing == null &&
            current.any(
              (row) =>
                  row.id == raw['id'] ||
                  row.position >= (raw['sortOrder'] as int),
            ))) {
      throw const FormatException('Unconfirmed community rule receipt');
    }
    return CommunityRule(
      id: raw['id'] as String,
      position: raw['sortOrder'] as int,
      title: title,
      detail: description,
    );
  }

  Future<CommunityRule> addRuleExact(
    String communityId,
    List<CommunityRule> current, {
    required String title,
    String? description,
  }) async {
    final cleanTitle = title.trim(), cleanDescription = description?.trim();
    final detail = cleanDescription == null || cleanDescription.isEmpty
        ? null
        : cleanDescription;
    if (communityId.isEmpty ||
        cleanTitle.isEmpty ||
        cleanTitle.length > 160 ||
        (detail?.length ?? 0) > 1000 ||
        current.length >= 20) {
      throw const FormatException('Invalid community rule');
    }
    var complete = false;
    final raw = await _api.postExactSession(
      '/api/v1/communities/${Uri.encodeComponent(communityId)}/rules',
      expectedStatus: 201,
      body: {'title': cleanTitle, 'description': ?detail},
      onHeaders: (h) => complete = _wholeCommunityJson(h),
    );
    if (!complete) throw const FormatException('Unconfirmed community rule');
    return _ruleWriteReceipt(raw, cleanTitle, detail, current: current);
  }

  Future<CommunityRule> editRuleExact(
    String communityId,
    CommunityRule existing, {
    required String title,
    String? description,
  }) async {
    final cleanTitle = title.trim(), cleanDescription = description?.trim();
    final detail = cleanDescription == null || cleanDescription.isEmpty
        ? null
        : cleanDescription;
    if (communityId.isEmpty ||
        !_ruleUuid.hasMatch(existing.id) ||
        cleanTitle.isEmpty ||
        cleanTitle.length > 160 ||
        (detail?.length ?? 0) > 1000) {
      throw const FormatException('Invalid community rule');
    }
    final changes = <String, Object?>{
      if (cleanTitle != existing.title) 'title': cleanTitle,
      if (detail != existing.detail) 'description': detail ?? '',
    };
    if (changes.isEmpty) return existing;
    var complete = false;
    final raw = await _api.patchExactSession(
      '/api/v1/communities/${Uri.encodeComponent(communityId)}/rules/${Uri.encodeComponent(existing.id)}',
      body: changes,
      onHeaders: (h) => complete = _wholeCommunityJson(h),
    );
    if (!complete) throw const FormatException('Unconfirmed community rule');
    return _ruleWriteReceipt(raw, cleanTitle, detail, existing: existing);
  }

  Future<void> removeRuleExact(String communityId, String ruleId) async {
    if (communityId.isEmpty ||
        !_ruleUuid.hasMatch(ruleId) ||
        !await _api.deleteExactSessionNoContent(
          '/api/v1/communities/${Uri.encodeComponent(communityId)}/rules/${Uri.encodeComponent(ruleId)}',
          requireEmptyBody: true,
        )) {
      throw const FormatException('Unconfirmed community rule removal');
    }
  }

  Future<void> addRule(
    String communityId, {
    required String title,
    String? detail,
  }) => _api.post(
    '/api/v1/communities/${Uri.encodeComponent(communityId)}/rules',
    body: {'title': title, 'description': ?detail},
  );

  Future<void> updateRule(
    String communityId,
    String ruleId,
    Map<String, Object?> changes,
  ) => _api.patch(
    '/api/v1/communities/${Uri.encodeComponent(communityId)}/rules/${Uri.encodeComponent(ruleId)}',
    body: changes,
  );

  /// Removes a rule. The others are deliberately **not** renumbered, because past moderation decisions
  /// cite them by position.
  Future<void> removeRule(String communityId, String ruleId) => _api.delete(
    '/api/v1/communities/${Uri.encodeComponent(communityId)}/rules/${Uri.encodeComponent(ruleId)}',
  );

  // ------------------------------------------------------------ announcements

  Future<List<CommunityAnnouncement>> announcements(
    String communityId, {
    int limit = 20,
  }) async {
    final json = await _api.get(
      '/api/v1/communities/${Uri.encodeComponent(communityId)}/announcements',
      query: {'limit': limit},
    );
    return _array(
      json,
    ).map(CommunityAnnouncement.fromJson).toList(growable: false);
  }

  Future<CommunityAnnouncement> postAnnouncementExact(
    String communityId,
    String actor,
    String body,
  ) async {
    final clean = body.trim();
    if (communityId.isEmpty ||
        actor.isEmpty ||
        clean.isEmpty ||
        clean.length > 2000) {
      throw const FormatException('Invalid community announcement');
    }
    var complete = false;
    final raw = await _api.postExactSession(
      '/api/v1/communities/${Uri.encodeComponent(communityId)}/announcements',
      expectedStatus: 201,
      body: {'body': clean},
      onHeaders: (h) => complete = _wholeCommunityJson(h),
    );
    if (!complete ||
        raw is! Map<String, dynamic> ||
        raw['id'] is! String ||
        !_ruleUuid.hasMatch(raw['id'] as String) ||
        raw['communityId'] != communityId ||
        raw['createdBy'] != actor ||
        raw['body'] != clean ||
        raw['pinnedUntil'] != null ||
        raw['createdAt'] is! String ||
        DateTime.tryParse(raw['createdAt'] as String)?.isUtc != true ||
        raw['postId'] != null ||
        (raw['createdByHandle'] != null && raw['createdByHandle'] is! String)) {
      throw const FormatException('Unconfirmed community announcement');
    }
    return CommunityAnnouncement(
      id: raw['id'] as String,
      body: clean,
      authorId: actor,
      authorDisplayName: raw['createdByHandle'] as String?,
      createdAt: DateTime.parse(raw['createdAt'] as String),
    );
  }

  Future<void> postAnnouncement(String communityId, String body) => _api.post(
    '/api/v1/communities/${Uri.encodeComponent(communityId)}/announcements',
    body: {'body': body},
  );

  Future<void> deleteAnnouncement(
    String communityId,
    String announcementId,
  ) => _api.delete(
    '/api/v1/communities/${Uri.encodeComponent(communityId)}/announcements/${Uri.encodeComponent(announcementId)}',
  );

  // ------------------------------------------------------------------ invites

  /// The API accepts one explicitly chosen person per invitation. Never retry
  /// automatically or infer success from a generic 2xx response.
  Future<String> invite(String communityId, String userId) async {
    final epoch = _api.credentialEpoch;
    final uuid = RegExp(
      r'^[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$',
    );
    if (!_api.hasSession ||
        !uuid.hasMatch(communityId) ||
        !uuid.hasMatch(userId)) {
      throw _inviteUnconfirmed();
    }
    var complete = false;
    final json = await _api.postExactSession(
      '/api/v1/communities/${Uri.encodeComponent(communityId)}/invites',
      expectedStatus: 201,
      body: {'userId': userId},
      onHeaders: (headers) {
        final type = headers['content-type'];
        complete =
            type != null &&
            !type.contains(',') &&
            type.split(';').first.trim().toLowerCase() == 'application/json' &&
            !headers.containsKey('content-range');
      },
    );
    if (!complete ||
        !_api.hasSession ||
        epoch != _api.credentialEpoch ||
        json is! Map<String, dynamic>) {
      throw _inviteUnconfirmed();
    }
    final id = json['inviteId'];
    if (id is! String || !uuid.hasMatch(id)) {
      throw _inviteUnconfirmed();
    }
    return id;
  }

  Future<List<CommunityInvite>> invitations({int limit = 30}) async {
    var complete = false;
    final json = await _api.readExactSession(
      '/api/v1/communities/invites?limit=$limit',
      onHeaders: (headers) {
        final type = headers['content-type'];
        complete =
            type != null &&
            !type.contains(',') &&
            type.split(';').first.trim().toLowerCase() == 'application/json' &&
            !headers.containsKey('content-range') &&
            !headers.containsKey('x-next-cursor');
      },
    );
    if (!complete || json is! List) {
      throw const FormatException('Invalid invitations list.');
    }
    final ids = <String>{};
    final invites = <CommunityInvite>[];
    for (final row in json) {
      if (row is! Map<String, dynamic>) {
        throw const FormatException('Invalid invitation.');
      }
      final invite = CommunityInvite.fromJson(row);
      if (!ids.add(invite.inviteId)) {
        throw const FormatException('Duplicate invitation.');
      }
      invites.add(invite);
    }
    return invites;
  }

  /// An unknown count never masquerades as an exact zero.
  Future<int?> invitationCount() async {
    try {
      var complete = false;
      final json = await _api.readExactSession(
        '/api/v1/communities/invites/count',
        onHeaders: (headers) {
          final type = headers['content-type'];
          complete =
              type != null &&
              !type.contains(',') &&
              type.split(';').first.trim().toLowerCase() ==
                  'application/json' &&
              !headers.containsKey('content-range');
        },
      );
      if (!complete || json is! Map<String, dynamic>) return null;
      final pending = json['pending'];
      return pending is int && pending >= 0 && pending <= 9007199254740991
          ? pending
          : null;
    } catch (_) {
      return null;
    }
  }

  Future<void> acceptInvite(String inviteId) =>
      _decideInvite(inviteId, 'accept');

  Future<void> declineInvite(String inviteId) =>
      _decideInvite(inviteId, 'decline');

  Future<void> _decideInvite(String inviteId, String decision) async {
    final uuid = RegExp(
      r'^[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$',
    );
    if (!uuid.hasMatch(inviteId) ||
        !await _api.postExactSessionNoContent(
          '/api/v1/communities/invites/${Uri.encodeComponent(inviteId)}/$decision',
        )) {
      throw _inviteUnconfirmed();
    }
  }

  static ApiException _inviteUnconfirmed() => ApiException(
    status: 409,
    code: 'INVITE_OUTCOME_UNCONFIRMED',
    message:
        'The invitation outcome could not be confirmed. Refresh your invitations before retrying.',
  );

  // ----------------------------------------------------------- join requests

  Future<CursorPage<CommunityJoinRequest>> joinRequestsExact(
    String communityId, {
    String? cursor,
    int limit = 30,
  }) async {
    if (limit < 1 || limit > 50 || (cursor != null && cursor.trim().isEmpty)) {
      throw const FormatException('Invalid join request window');
    }
    var complete = false;
    final raw = await _api.readExactSession(
      '/api/v1/communities/${Uri.encodeComponent(communityId)}/join-requests?limit=$limit${cursor == null ? '' : '&cursor=${Uri.encodeQueryComponent(cursor)}'}',
      fresh: true,
      onHeaders: (h) => complete = _wholeCommunityJson(h),
    );
    if (!complete ||
        raw is! Map<String, dynamic> ||
        raw['items'] is! List ||
        (raw['items'] as List).length > limit ||
        !raw.containsKey('nextCursor') ||
        raw['totalCount'] is! int ||
        (raw['totalCount'] as int) < 0) {
      throw const FormatException('Unconfirmed join request page');
    }
    final next = raw['nextCursor'];
    if (next != null &&
        (next is! String || next.trim().isEmpty || next == cursor)) {
      throw const FormatException('Invalid join request continuation');
    }
    final rows = <CommunityJoinRequest>[], ids = <String>{};
    for (final row in raw['items'] as List) {
      if (row is! Map<String, dynamic> ||
          row['id'] is! String ||
          !_ruleUuid.hasMatch(row['id'] as String) ||
          !ids.add(row['id'] as String) ||
          row['communityId'] != communityId ||
          row['userId'] is! String ||
          !_ruleUuid.hasMatch(row['userId'] as String) ||
          row['state'] != 'PENDING' ||
          row['decidedAt'] != null ||
          row['decidedBy'] != null ||
          row['createdAt'] is! String ||
          DateTime.tryParse(row['createdAt'] as String)?.isUtc != true ||
          const [
            'handle',
            'displayName',
            'message',
          ].any((key) => row[key] != null && row[key] is! String)) {
        throw const FormatException('Unconfirmed join request row');
      }
      rows.add(
        CommunityJoinRequest(
          requestId: row['id'] as String,
          userId: row['userId'] as String,
          communityId: communityId,
          handle: row['handle'] as String?,
          displayName: row['displayName'] as String?,
          message: row['message'] as String?,
          createdAt: DateTime.parse(row['createdAt'] as String),
        ),
      );
    }
    return CursorPage(
      items: List.unmodifiable(rows),
      nextCursor: next as String?,
    );
  }

  Future<void> decideJoinRequestExact(
    String communityId,
    String requestId, {
    required bool approve,
  }) async {
    if (!_ruleUuid.hasMatch(requestId) ||
        communityId.isEmpty ||
        !await _api.postExactSessionNoContent(
          '/api/v1/communities/${Uri.encodeComponent(communityId)}/join-requests/${Uri.encodeComponent(requestId)}/${approve ? 'approve' : 'deny'}',
        )) {
      throw const FormatException('Unconfirmed join request decision');
    }
  }

  Future<List<Map<String, dynamic>>> bansExact(
    String communityId, {
    int limit = 30,
  }) async {
    if (limit < 1 || limit > 50) {
      throw const FormatException('Invalid ban window');
    }
    var complete = false;
    final raw = await _api.readExactSession(
      '/api/v1/communities/${Uri.encodeComponent(communityId)}/bans?limit=$limit',
      fresh: true,
      onHeaders: (h) => complete = _wholeCommunityJson(h),
    );
    if (!complete || raw is! List || raw.length > limit) {
      throw const FormatException('Unconfirmed community bans');
    }
    final rows = <Map<String, dynamic>>[], seen = <String>{};
    for (final row in raw) {
      if (row is! Map<String, dynamic> ||
          row['userId'] is! String ||
          !_ruleUuid.hasMatch(row['userId'] as String) ||
          !seen.add(row['userId'] as String) ||
          row['active'] is! bool ||
          (row['active'] == false && row['expiresAt'] == null) ||
          row['bannedBy'] is! String ||
          !_ruleUuid.hasMatch(row['bannedBy'] as String) ||
          row['createdAt'] is! String ||
          DateTime.tryParse(row['createdAt'] as String)?.isUtc != true ||
          (row['expiresAt'] != null &&
              (row['expiresAt'] is! String ||
                  DateTime.tryParse(row['expiresAt'] as String)?.isUtc !=
                      true)) ||
          (row['reason'] != null && row['reason'] is! String)) {
        throw const FormatException('Unconfirmed community ban row');
      }
      rows.add(
        Map.unmodifiable({
          'userId': row['userId'],
          'active': row['active'],
          'reason': row['reason'],
          'expiresAt': row['expiresAt'],
          'createdAt': row['createdAt'],
        }),
      );
    }
    return List.unmodifiable(rows);
  }

  Future<void> unbanExact(String communityId, String userId) async {
    if (communityId.isEmpty ||
        !_ruleUuid.hasMatch(userId) ||
        !await _api.deleteExactSessionNoContent(
          '/api/v1/communities/${Uri.encodeComponent(communityId)}/bans/${Uri.encodeComponent(userId)}',
          requireEmptyBody: true,
        )) {
      throw const FormatException('Unconfirmed community ban removal');
    }
  }

  Future<List<Map<String, dynamic>>> moderationLogExact(
    String communityId, {
    int limit = 50,
  }) async {
    if (limit < 1 || limit > 50) {
      throw const FormatException('Invalid moderation log window');
    }
    var complete = false;
    final raw = await _api.readExactSession(
      '/api/v1/communities/${Uri.encodeComponent(communityId)}/moderation-log?limit=$limit',
      fresh: true,
      onHeaders: (h) => complete = _wholeCommunityJson(h),
    );
    if (!complete || raw is! List || raw.length > limit) {
      throw const FormatException('Unconfirmed community moderation history');
    }
    const actions = {
      'MEMBER_REMOVED',
      'MEMBER_BANNED',
      'MEMBER_UNBANNED',
      'ROLE_ASSIGNED',
      'JOIN_REQUEST_APPROVED',
      'JOIN_REQUEST_DENIED',
      'RULE_ADDED',
      'RULE_UPDATED',
      'RULE_REMOVED',
      'ANNOUNCEMENT_POSTED',
      'ANNOUNCEMENT_REMOVED',
      'SETTINGS_UPDATED',
      'OWNERSHIP_TRANSFERRED',
      'POST_PINNED',
      'POST_UNPINNED',
      'POST_REMOVED',
    };
    final rows = <Map<String, dynamic>>[], seen = <String>{};
    for (final row in raw) {
      if (row is! Map<String, dynamic> ||
          row['id'] is! String ||
          !_ruleUuid.hasMatch(row['id'] as String) ||
          !seen.add(row['id'] as String) ||
          !actions.contains(row['action']) ||
          row['actorId'] is! String ||
          !_ruleUuid.hasMatch(row['actorId'] as String) ||
          (row['targetType'] != null &&
              !const {
                'MEMBER',
                'JOIN_REQUEST',
                'RULE',
                'ANNOUNCEMENT',
                'COMMUNITY',
                'POST',
              }.contains(row['targetType'])) ||
          (row['targetId'] != null &&
              (row['targetId'] is! String ||
                  !_ruleUuid.hasMatch(row['targetId'] as String))) ||
          row['createdAt'] is! String ||
          DateTime.tryParse(row['createdAt'] as String)?.isUtc != true ||
          (row['reason'] != null && row['reason'] is! String)) {
        throw const FormatException('Unconfirmed community moderation record');
      }
      rows.add(
        Map.unmodifiable({
          'action': row['action'],
          'createdAt': row['createdAt'],
          'reason': row['reason'],
        }),
      );
    }
    return List.unmodifiable(rows);
  }

  Future<List<CommunityJoinRequest>> joinRequests(
    String communityId, {
    int limit = 30,
  }) async {
    final json = await _api.get(
      '/api/v1/communities/${Uri.encodeComponent(communityId)}/join-requests',
      query: {'limit': limit},
    );
    return _array(
      json,
    ).map(CommunityJoinRequest.fromJson).toList(growable: false);
  }

  Future<void> approveJoinRequest(
    String communityId,
    String requestId,
  ) => _api.post(
    '/api/v1/communities/${Uri.encodeComponent(communityId)}/join-requests/${Uri.encodeComponent(requestId)}/approve',
  );

  Future<void> denyJoinRequest(
    String communityId,
    String requestId,
  ) => _api.post(
    '/api/v1/communities/${Uri.encodeComponent(communityId)}/join-requests/${Uri.encodeComponent(requestId)}/deny',
  );

  Future<List<CommunityJoinRequest>> myJoinRequests() async {
    final json = await _api.get('/api/v1/communities/join-requests/mine');
    return _array(
      json,
    ).map(CommunityJoinRequest.fromJson).toList(growable: false);
  }

  Future<void> withdrawJoinRequest(String requestId) => _api.delete(
    '/api/v1/communities/join-requests/${Uri.encodeComponent(requestId)}',
  );

  // ----------------------------------------------------------------- logs

  Future<List<Map<String, dynamic>>> moderationLog(
    String communityId, {
    int limit = 50,
  }) async {
    final json = await _api.get(
      '/api/v1/communities/${Uri.encodeComponent(communityId)}/moderation-log',
      query: {'limit': limit},
    );
    return _array(json).toList(growable: false);
  }

  Future<CursorPage<Event>> events(
    String communityId, {
    String? cursor,
    int limit = 20,
  }) async {
    final json = await _api.get(
      '/api/v1/communities/${Uri.encodeComponent(communityId)}/events',
      query: {'cursor': cursor, 'limit': limit},
    );
    if (json is Map<String, dynamic>) {
      return CursorPage.fromJson(json, Event.fromJson);
    }
    return CursorPage.fromArray(json, Event.fromJson);
  }

  Future<List<Event>> eventsExact(String communityId, {int limit = 20}) async {
    var complete = false;
    final raw = await _api.readExactSession(
      '/api/v1/communities/${Uri.encodeComponent(communityId)}/events?limit=$limit',
      fresh: true,
      onHeaders: (headers) => complete = _wholeCommunityJson(headers),
    );
    if (!complete || raw is! List || raw.length > limit) {
      throw const FormatException('Unconfirmed community events');
    }
    final rows = <Event>[], ids = <String>{};
    for (final entry in raw) {
      final event = EventService._eventReceipt(entry);
      if (event.communityId != communityId || !ids.add(event.id)) {
        throw const FormatException('Unconfirmed community event identity');
      }
      rows.add(event);
    }
    return List.unmodifiable(rows);
  }

  static CursorPage<Community> _page(Object? json) {
    if (json is Map<String, dynamic>) {
      return CursorPage.fromJson(json, Community.fromJson);
    }
    return CursorPage.fromArray(json, Community.fromJson);
  }

  static Iterable<Map<String, dynamic>> _array(Object? json) {
    final items = json is List
        ? json
        : (json is Map<String, dynamic>
              ? (json['items'] as List<dynamic>? ?? const [])
              : const []);
    return items.whereType<Map<String, dynamic>>();
  }
}

/// Events.
class EventService {
  EventService(this._api);

  final NexoraApiClient _api;

  Future<CursorPage<Event>> discover({String? cursor, int limit = 20}) =>
      _eventPage(
        '/api/v1/events',
        cursor: cursor,
        limit: limit,
        maxRows: limit,
      );

  /// Explicit UTC calendar date filter. Never derive dates from the
  /// device's offset or convert the selected local calendar midnight.
  Future<CursorPage<Event>> discoverByDate({
    required String from,
    required String through,
    String? cursor,
    int limit = 20,
  }) {
    final first = _utcCalendarDate(from), last = _utcCalendarDate(through);
    if (first == null ||
        last == null ||
        last.isBefore(first) ||
        limit < 1 ||
        limit > 50 ||
        (cursor != null && (cursor.trim().isEmpty || cursor.length > 8192))) {
      throw const FormatException('Invalid UTC event date range');
    }
    final upper = DateTime.utc(last.year, last.month, last.day + 1);
    return _eventPage(
      '/api/v1/events/by-date',
      cursor: cursor,
      limit: limit,
      maxRows: limit,
      filters: {'from': from, 'through': through},
      eligible: (event) =>
          event.visibility == 'PUBLIC' &&
          event.state == 'SCHEDULED' &&
          event.startsAt.isUtc &&
          !event.startsAt.isBefore(first) &&
          event.startsAt.isBefore(upper),
    );
  }

  static DateTime? _utcCalendarDate(String value) {
    if (!RegExp(r'^[0-9]{4}-[0-9]{2}-[0-9]{2}$').hasMatch(value)) return null;
    final year = int.parse(value.substring(0, 4));
    final month = int.parse(value.substring(5, 7));
    final day = int.parse(value.substring(8, 10));
    if (year < 1) return null;
    final date = DateTime.utc(year, month, day);
    return date.year == year && date.month == month && date.day == day
        ? date
        : null;
  }

  /// Hosted or GOING/INTERESTED events. Legacy replicas return a bounded
  /// merge (up to twice the requested size) rather than a complete history.
  Future<CursorPage<Event>> mine({
    required String owner,
    String? cursor,
    int limit = 20,
  }) => _eventPage(
    '/api/v1/events/mine',
    cursor: cursor,
    limit: limit,
    maxRows: limit * 2,
    eligible: (event) =>
        event.hostId == owner ||
        const {'GOING', 'INTERESTED'}.contains(event.viewerRsvp),
  );

  /// Both the legacy bounded tray and a paged tray use `Page<EventView>`.
  Future<CursorPage<Event>> invitations({String? cursor, int limit = 50}) =>
      _eventPage(
        '/api/v1/events/invitations',
        cursor: cursor,
        limit: limit,
        maxRows: 50,
        eligible: (event) => event.viewerInvited,
      );

  Future<CursorPage<Event>> _eventPage(
    String path, {
    String? cursor,
    required int limit,
    required int maxRows,
    bool Function(Event)? eligible,
    Map<String, String> filters = const {},
  }) async {
    final query = Uri(
      queryParameters: {'limit': '$limit', 'cursor': ?cursor, ...filters},
    ).query;
    var whole = false;
    final raw = await _api.readExactSession(
      '$path?$query',
      fresh: true,
      onHeaders: (headers) => whole = _wholeEventJson(headers),
    );
    if (!whole ||
        raw is! Map<String, dynamic> ||
        raw['items'] is! List ||
        (raw['items'] as List).length > maxRows ||
        !raw.containsKey('nextCursor') ||
        !raw.containsKey('totalCount') ||
        raw['totalCount'] != null) {
      throw const FormatException('Unconfirmed current events');
    }
    final next = raw['nextCursor'];
    if (next != null &&
        (next is! String || next.trim().isEmpty || next == cursor)) {
      throw const FormatException('Invalid event continuation');
    }
    final items = <Event>[], ids = <String>{};
    for (final row in raw['items'] as List) {
      final event = _eventReceipt(row);
      if (!ids.add(event.id) || (eligible != null && !eligible(event))) {
        throw const FormatException('Unconfirmed event list standing/identity');
      }
      items.add(event);
    }
    return CursorPage(items: items, nextCursor: next as String?);
  }

  Future<Event> byId(String eventId) async {
    final json = await _api.get(
      '/api/v1/events/${Uri.encodeComponent(eventId)}',
    );
    return Event.fromJson(json as Map<String, dynamic>);
  }

  static const _rsvpStates = {'GOING', 'INTERESTED', 'NOT_GOING'};
  static const _eventStates = {'SCHEDULED', 'CANCELLED', 'COMPLETED'};
  static const _eventVisibility = {
    'PUBLIC',
    'FOLLOWERS',
    'FRIENDS',
    'CLOSE_FRIENDS',
    'COMMUNITY',
    'PRIVATE',
  };

  static bool _wholeEventJson(Map<String, String> headers) {
    final h = {
      for (final entry in headers.entries) entry.key.toLowerCase(): entry.value,
    };
    return h['content-type']?.split(';').first.trim().toLowerCase() ==
            'application/json' &&
        !h.containsKey('content-range') &&
        !h.containsKey('x-next-cursor');
  }

  static bool _eventDate(Object? value) =>
      value is String && DateTime.tryParse(value) != null;

  /// The exact EventView is a private authorization projection, not a model
  /// whose missing permission, status or identity may be guessed.
  static Event _eventReceipt(Object? raw, {String? expectedId}) {
    if (raw is! Map<String, dynamic> ||
        raw['id'] is! String ||
        (raw['id'] as String).isEmpty ||
        (expectedId != null && raw['id'] != expectedId) ||
        raw['hostId'] is! String ||
        (raw['hostId'] as String).isEmpty ||
        raw['title'] is! String ||
        (raw['title'] as String).trim().isEmpty ||
        !_eventDate(raw['startsAt']) ||
        (raw['endsAt'] != null && !_eventDate(raw['endsAt'])) ||
        !_eventVisibility.contains(raw['visibility']) ||
        !_eventStates.contains(raw['state']) ||
        raw['online'] is! bool ||
        raw['canManage'] is! bool ||
        raw['viewerInvited'] is! bool ||
        (raw['viewerRsvp'] != null &&
            !_rsvpStates.contains(raw['viewerRsvp'])) ||
        raw['goingCount'] is! int ||
        (raw['goingCount'] as int) < 0 ||
        raw['interestedCount'] is! int ||
        (raw['interestedCount'] as int) < 0 ||
        raw['cohostIds'] is! List ||
        (raw['cohostIds'] as List).any((id) => id is! String || id.isEmpty)) {
      throw const FormatException('Unconfirmed event identity/standing');
    }
    final url = raw['onlineUrl'];
    if (url != null &&
        (url is! String ||
            raw['online'] != true ||
            !(raw['canManage'] == true || raw['viewerRsvp'] == 'GOING'))) {
      throw const FormatException('Unconfirmed event joining link standing');
    }
    if (raw['cancelReason'] != null &&
        (raw['cancelReason'] is! String ||
            (raw['cancelReason'] as String).trim().isEmpty)) {
      throw const FormatException('Unconfirmed cancellation reason');
    }
    return Event.fromJson(raw);
  }

  Future<Event> byIdExact(String eventId) async {
    var whole = false;
    final raw = await _api.readExactSession(
      '/api/v1/events/${Uri.encodeComponent(eventId)}',
      fresh: true,
      onHeaders: (headers) => whole = _wholeEventJson(headers),
    );
    if (!whole) throw const FormatException('Unconfirmed event response');
    return _eventReceipt(raw, expectedId: eventId);
  }

  /// A fresh exact same-event receipt for the public local calendar snapshot.
  /// Keep the original UTC wire strings: Event.fromJson alone normalizes
  /// some malformed calendar dates and cannot prove their exact form.
  Future<PublicEventCalendarSnapshot?> publicCalendarExact(
    String eventId, {
    required String productName,
    required DateTime Function() now,
  }) async {
    final epoch = _api.credentialEpoch, session = _api.sessionGeneration;
    if (!_api.hasSession) {
      throw const FormatException('Event scope unavailable');
    }
    var whole = false;
    final raw = await _api.readExactSession(
      '/api/v1/events/${Uri.encodeComponent(eventId)}',
      fresh: true,
      onHeaders: (headers) => whole = _wholeEventJson(headers),
    );
    if (!whole ||
        !_api.hasSession ||
        epoch != _api.credentialEpoch ||
        session != _api.sessionGeneration) {
      throw const FormatException('Unconfirmed event calendar response');
    }
    _eventReceipt(raw, expectedId: eventId);
    final fields = raw as Map<String, dynamic>;
    return PublicEventCalendarSnapshot.checked(
      id: fields['id'],
      title: fields['title'],
      visibility: fields['visibility'],
      state: fields['state'],
      startsAt: fields['startsAt'],
      endsAt: fields['endsAt'],
      productName: productName,
      now: now(),
    );
  }

  /// Current community context for the event form; route extras are display
  /// hints only and never proof of current membership or the target's name.
  Future<String> eventCommunityName(String communityId) async {
    var whole = false;
    final raw = await _api.readExactSession(
      '/api/v1/communities/${Uri.encodeComponent(communityId)}',
      fresh: true,
      onHeaders: (headers) => whole = _wholeEventJson(headers),
    );
    if (!whole ||
        raw is! Map<String, dynamic> ||
        raw['id'] != communityId ||
        raw['name'] is! String ||
        (raw['name'] as String).trim().isEmpty ||
        raw['canRead'] != true ||
        raw['viewerBanned'] != false ||
        !const {'MEMBER', 'MODERATOR', 'OWNER'}.contains(raw['viewerRole'])) {
      throw const FormatException('Community event context unavailable');
    }
    return raw['name'] as String;
  }

  static String? _trimEventText(Object? value) {
    if (value == null) return null;
    if (value is! String) throw const FormatException('Invalid event text');
    final trimmed = value.trim();
    return trimmed.isEmpty ? null : trimmed;
  }

  static DateTime? _requestTime(Object? value) {
    if (value == null) return null;
    if (value is! String) throw const FormatException('Invalid event time');
    final parsed = DateTime.tryParse(value);
    if (parsed == null) throw const FormatException('Invalid event time');
    return parsed;
  }

  static bool _sameTime(DateTime? a, DateTime? b) =>
      a == null ? b == null : b != null && a.isAtSameMomentAs(b);

  static bool _matchesVenue(Event event, Map<String, Object?> body) =>
      event.online == body['online'] &&
      event.onlineUrl ==
          (body['online'] == true ? _trimEventText(body['onlineUrl']) : null) &&
      event.locationName ==
          (body['online'] == true
              ? null
              : _trimEventText(body['locationName']));

  static void _validateVenue(Map<String, Object?> body) {
    if (body['online'] is! bool ||
        (body['online'] == true &&
            !Event.safeOnlineUrl(_trimEventText(body['onlineUrl']))) ||
        (body['online'] == false && body['onlineUrl'] != null) ||
        (_trimEventText(body['locationName'])?.length ?? 0) > 200) {
      throw const FormatException('Invalid event venue');
    }
  }

  /// One exact 201. The caller reserves the same immutable request in the
  /// owner/context review beforehand. No automatic replay or guessed receipt.
  Future<Event> create(
    Map<String, Object?> body, {
    required String owner,
  }) async {
    final start = _requestTime(body['startsAt']),
        end = _requestTime(body['endsAt']);
    final title = _trimEventText(body['title']),
        description = _trimEventText(body['description']);
    final visibility = body['visibility'], community = body['communityId'];
    if (owner.isEmpty ||
        body.keys.any(
          (key) => !const {
            'title',
            'startsAt',
            'endsAt',
            'description',
            'visibility',
            'online',
            'onlineUrl',
            'locationName',
            'timezone',
            'communityId',
          }.contains(key),
        ) ||
        (community != null && (community is! String || community.isEmpty)) ||
        title == null ||
        title.length > 160 ||
        (description?.length ?? 0) > 5000 ||
        start == null ||
        (end != null && !end.isAfter(start)) ||
        !_eventVisibility.contains(visibility) ||
        (visibility == 'COMMUNITY') !=
            (community is String && community.isNotEmpty) ||
        body['timezone'] is! String ||
        (body['timezone'] as String).isEmpty ||
        (body['timezone'] as String).length > 64) {
      throw const FormatException('Invalid event request');
    }
    _validateVenue(body);
    var whole = false;
    final raw = await _api.postExactSession(
      '/api/v1/events',
      expectedStatus: 201,
      body: body,
      onHeaders: (headers) => whole = _wholeEventJson(headers),
    );
    if (!whole) throw const FormatException('Unconfirmed created event');
    final event = _eventReceipt(raw);
    if (!RegExp(
          r'^[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$',
        ).hasMatch(event.id) ||
        event.hostId != owner ||
        !event.canManage ||
        event.state != 'SCHEDULED' ||
        event.title != title ||
        event.description != description ||
        !event.startsAt.isAtSameMomentAs(start) ||
        !_sameTime(event.endsAt, end) ||
        event.visibility != visibility ||
        event.communityId != community ||
        event.pageId != null ||
        event.timezone != body['timezone'] ||
        !_matchesVenue(event, body)) {
      throw const FormatException('Unconfirmed created event receipt');
    }
    return event;
  }

  /// One exact 200 with the actual selected manager event and changed fields.
  Future<Event> update(Event baseline, Map<String, Object?> changes) async {
    if (!baseline.canManage ||
        baseline.state != 'SCHEDULED' ||
        changes.isEmpty ||
        changes.keys.any(
          (key) => !const {
            'title',
            'description',
            'startsAt',
            'endsAt',
            'timezone',
            'relocate',
            'online',
            'onlineUrl',
            'locationName',
            'visibility',
          }.contains(key),
        )) {
      throw const FormatException('Invalid event update');
    }
    if (changes['relocate'] == true) _validateVenue(changes);
    final start = _requestTime(changes['startsAt']),
        end = _requestTime(changes['endsAt']);
    if (changes.containsKey('startsAt') &&
        (start == null || (end != null && !end.isAfter(start)))) {
      throw const FormatException('Invalid event schedule');
    }
    var whole = false;
    final raw = await _api.patchExactSession(
      '/api/v1/events/${Uri.encodeComponent(baseline.id)}',
      body: changes,
      onHeaders: (headers) => whole = _wholeEventJson(headers),
    );
    if (!whole) throw const FormatException('Unconfirmed event update');
    final event = _eventReceipt(raw, expectedId: baseline.id);
    if (!event.canManage ||
        event.state != 'SCHEDULED' ||
        event.hostId != baseline.hostId ||
        event.communityId != baseline.communityId ||
        event.pageId != baseline.pageId ||
        (changes.containsKey('title') &&
            event.title != _trimEventText(changes['title'])) ||
        (changes.containsKey('description') &&
            event.description != _trimEventText(changes['description'])) ||
        (start != null &&
            (!_sameTime(event.startsAt, start) ||
                !_sameTime(event.endsAt, end) ||
                (changes['timezone'] != null &&
                    event.timezone != changes['timezone']))) ||
        (changes['relocate'] == true && !_matchesVenue(event, changes)) ||
        (changes.containsKey('visibility') &&
            event.visibility != changes['visibility'])) {
      throw const FormatException('Unconfirmed updated event receipt');
    }
    return event;
  }

  /// Answers an event.
  ///
  /// Returns the reloaded event, and the caller **must** render from it rather than from optimistic
  /// local state: the joining link is withheld from anybody who has not answered `GOING`, so a client
  /// that flips its own state and reuses a link it already held would leak it after a withdrawal.
  Future<Event> rsvp(String eventId, String response) async {
    if (!_rsvpStates.contains(response)) {
      throw const FormatException('Invalid RSVP');
    }
    var whole = false;
    final raw = await _api.postExactSession(
      '/api/v1/events/${Uri.encodeComponent(eventId)}/rsvp',
      expectedStatus: 200,
      body: {'status': response},
      onHeaders: (headers) => whole = _wholeEventJson(headers),
    );
    if (!whole) throw const FormatException('Unconfirmed RSVP');
    final event = _eventReceipt(raw, expectedId: eventId);
    if (event.viewerRsvp != response) {
      throw const FormatException('Unconfirmed RSVP standing');
    }
    return event;
  }

  /// A repeat cancellation returns the original current reason. Render only
  /// that actual terminal view; do not claim the newly entered reason won.
  Future<Event> cancel(String eventId, {required String reason}) async {
    final text = reason.trim();
    if (text.isEmpty || text.length > 500) {
      throw const FormatException('Invalid cancellation reason');
    }
    var whole = false;
    final raw = await _api.postExactSession(
      '/api/v1/events/${Uri.encodeComponent(eventId)}/cancel',
      expectedStatus: 200,
      body: {'reason': text},
      onHeaders: (headers) => whole = _wholeEventJson(headers),
    );
    if (!whole) throw const FormatException('Unconfirmed event cancellation');
    final event = _eventReceipt(raw, expectedId: eventId);
    if (!event.isCancelled) {
      throw const FormatException('Unconfirmed cancellation state');
    }
    return event;
  }

  /// The first page of the roster, for the inline list on the event screen. Host and co-hosts only; 404 to
  /// anybody else.
  Future<List<EventAttendee>> attendees(
    String eventId, {
    String? status,
    int limit = 50,
  }) async => (await roster(eventId, status: status, limit: limit)).items;

  /// One page of the roster, filtered by answer (`GOING` | `INTERESTED` | `NOT_GOING`) and paged by cursor. The
  /// cursor is bound to the caller and the filter, so a new filter starts from the top.
  Future<CursorPage<EventAttendee>> roster(
    String eventId, {
    String? status,
    String? cursor,
    int limit = 50,
  }) async {
    final json = await _api.get(
      '/api/v1/events/${Uri.encodeComponent(eventId)}/attendees',
      query: {'limit': limit, 'status': ?status, 'cursor': ?cursor},
    );
    return CursorPage.fromJson(
      json as Map<String, dynamic>,
      EventAttendee.fromJson,
    );
  }

  /// Manager-only exact current roster, with the actual opaque continuation.
  Future<CursorPage<EventAttendee>> rosterExact(
    String eventId, {
    String? status,
    String? cursor,
    int limit = 50,
  }) async {
    if (status != null && !_rsvpStates.contains(status)) {
      throw const FormatException('Invalid roster filter');
    }
    final query = Uri(
      queryParameters: {
        'limit': '$limit',
        'status': ?status,
        'cursor': ?cursor,
      },
    ).query;
    var whole = false;
    final raw = await _api.readExactSession(
      '/api/v1/events/${Uri.encodeComponent(eventId)}/attendees?$query',
      fresh: true,
      onHeaders: (headers) => whole = _wholeEventJson(headers),
    );
    if (!whole ||
        raw is! Map<String, dynamic> ||
        raw['items'] is! List ||
        (raw['items'] as List).length > limit) {
      throw const FormatException('Unconfirmed attendee roster');
    }
    final next = raw['nextCursor'], total = raw['totalCount'];
    if (next != null &&
            (next is! String || next.trim().isEmpty || next == cursor) ||
        total != null && (total is! int || total < 0)) {
      throw const FormatException('Invalid roster continuation');
    }
    final items = <EventAttendee>[], ids = <String>{};
    for (final row in raw['items'] as List) {
      if (row is! Map<String, dynamic> ||
          row['userId'] is! String ||
          (row['userId'] as String).isEmpty ||
          !ids.add(row['userId'] as String) ||
          !_rsvpStates.contains(row['status']) ||
          (status != null && row['status'] != status) ||
          row['invited'] is! bool ||
          !_eventDate(row['respondedAt'])) {
        throw const FormatException('Invalid attendee standing');
      }
      items.add(EventAttendee.fromJson(row));
    }
    return CursorPage(
      items: items,
      nextCursor: next as String?,
      totalCount: total as int?,
    );
  }

  /// A single explicit current manager invitation. The native receipt
  /// identifies only the invited subset and skipped count; it does not reveal
  /// the reason for a skip. Return counts only to the caller.
  Future<({int invited, int skipped})> inviteOneExact(
    Event baseline, {
    required String actor,
    required String inviteeId,
  }) async {
    if (!validCohostStanding(baseline, actor) ||
        baseline.state != 'SCHEDULED' ||
        !_cohostUuid.hasMatch(inviteeId) ||
        inviteeId == actor) {
      throw const FormatException('Invalid current event invitation');
    }
    var whole = false;
    final raw = await _api.postExactSession(
      '/api/v1/events/${Uri.encodeComponent(baseline.id)}/invites',
      expectedStatus: 200,
      body: {
        'inviteeIds': [inviteeId],
      },
      onHeaders: (h) => whole = _wholeEventJson(h),
    );
    if (!whole ||
        raw is! Map<String, dynamic> ||
        raw['invited'] is! List ||
        raw['skipped'] is! int) {
      throw const FormatException('Unconfirmed event invitation receipt');
    }
    final invited = raw['invited'] as List, skipped = raw['skipped'] as int;
    if (invited.length > 1 ||
        invited.any((id) => id != inviteeId) ||
        skipped != 1 - invited.length) {
      throw const FormatException('Unconfirmed event invitation subset');
    }
    return (invited: invited.length, skipped: skipped);
  }

  Future<void> invite(String eventId, List<String> userIds) => _api.post(
    '/api/v1/events/${Uri.encodeComponent(eventId)}/invites',
    body: {'inviteeIds': userIds},
  );

  static final _cohostUuid = RegExp(
    r'^[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$',
  );

  /// Current co-host IDs are a bounded exact authorization projection, not
  /// display identities. Only a separately authorized visible attendee may
  /// become the selected target of a host action.
  static bool validCohostStanding(Event event, String actor) =>
      event.canManage &&
      event.cohostIds.length <= 20 &&
      event.cohostIds.toSet().length == event.cohostIds.length &&
      event.cohostIds.every(_cohostUuid.hasMatch) &&
      !event.cohostIds.contains(event.hostId) &&
      (event.hostId == actor || event.cohostIds.contains(actor));

  Future<Event> changeCohostExact(
    Event baseline, {
    required String actor,
    required String userId,
    required bool add,
  }) async {
    final host = baseline.hostId == actor;
    if (!validCohostStanding(baseline, actor) ||
        !_cohostUuid.hasMatch(userId) ||
        userId == baseline.hostId ||
        (!host && (add || userId != actor)) ||
        baseline.cohostIds.contains(userId) == add ||
        (add &&
            (baseline.state != 'SCHEDULED' ||
                baseline.cohostIds.length >= 20))) {
      throw const FormatException('Unconfirmed current co-host standing');
    }
    var whole = false;
    final path = '/api/v1/events/${Uri.encodeComponent(baseline.id)}/cohosts';
    final raw = add
        ? await _api.postExactSession(
            path,
            expectedStatus: 200,
            body: {'userId': userId},
            onHeaders: (h) => whole = _wholeEventJson(h),
          )
        : await _api.deleteExactSessionJson(
            '$path/${Uri.encodeComponent(userId)}',
            onHeaders: (h) => whole = _wholeEventJson(h),
          );
    if (!whole) throw const FormatException('Unconfirmed co-host receipt');
    final event = _eventReceipt(raw, expectedId: baseline.id);
    if (event.hostId != baseline.hostId ||
        event.cohostIds.length > 20 ||
        event.cohostIds.toSet().length != event.cohostIds.length ||
        !event.cohostIds.every(_cohostUuid.hasMatch) ||
        event.cohostIds.contains(event.hostId) ||
        event.cohostIds.contains(userId) != add ||
        event.canManage != (host || event.cohostIds.contains(actor))) {
      throw const FormatException('Unconfirmed co-host receipt');
    }
    return event;
  }

  Future<void> addCohost(String eventId, String userId) => _api.post(
    '/api/v1/events/${Uri.encodeComponent(eventId)}/cohosts',
    body: {'userId': userId},
  );

  Future<void> removeCohost(String eventId, String userId) => _api.delete(
    '/api/v1/events/${Uri.encodeComponent(eventId)}/cohosts/${Uri.encodeComponent(userId)}',
  );
}
