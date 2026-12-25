import '../core/api_client.dart';
import '../core/api_exception.dart';
import '../models/community.dart';
import '../models/cursor_page.dart';
import '../models/event.dart';

/// Communities — which are also groups; there is no second concept.
class CommunityService {
  CommunityService(this._api);

  final NexoraApiClient _api;

  Future<CursorPage<Community>> discover({String? category, String? cursor, int limit = 20}) async {
    final json = await _api
        .get('/api/v1/communities', query: {'category': category, 'cursor': cursor, 'limit': limit});
    return _page(json);
  }

  Future<CursorPage<Community>> search(String query, {String? cursor, int limit = 20}) async {
    final json = await _api
        .get('/api/v1/communities/search', query: {'q': query, 'cursor': cursor, 'limit': limit});
    return _page(json);
  }

  Future<CursorPage<Community>> mine({String? cursor, int limit = 30}) async {
    final json = await _api.get('/api/v1/communities/mine', query: {'cursor': cursor, 'limit': limit});
    return _page(json);
  }

  /// A profile's Communities tab: the communities [userId] belongs to, as the caller may see them, newest
  /// membership first. The owner sees all of theirs; anybody else sees public ones and restricted ones they
  /// are also in, never private ones.
  ///
  /// `404` when the profile is not visible to the caller; `403 COMMUNITIES_LIST_PRIVATE` when the profile is
  /// and the owner's setting withholds the tab — which is never an empty page.
  Future<CursorPage<Community>> joinedBy(String userId, {String? cursor, int limit = 20}) async {
    final json = await _api.get('/api/v1/communities/joined-by/${Uri.encodeComponent(userId)}',
        query: {'cursor': cursor, 'limit': limit});
    return _page(json);
  }

  Future<Community> byId(String communityId) async {
    final json = await _api.get('/api/v1/communities/${Uri.encodeComponent(communityId)}');
    return Community.fromJson(json as Map<String, dynamic>);
  }

  /// By slug.
  ///
  /// A `PRIVATE` community answers `404` here with the same error code as a slug that was never
  /// registered, so a not-found result is **not** evidence the slug is free.
  Future<Community> bySlug(String slug) async {
    final json = await _api.get('/api/v1/communities/by-slug/${Uri.encodeComponent(slug)}');
    return Community.fromJson(json as Map<String, dynamic>);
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
    final json = await _api.post('/api/v1/communities', body: {
      'name': name,
      'slug': slug,
      'visibility': visibility,
      'approvalRequired': approvalRequired,
      'postApprovalRequired': postApprovalRequired,
      'memberInviteEnabled': memberInviteEnabled,
      'description': ?description,
      'category': ?category,
    });
    return Community.fromJson(json as Map<String, dynamic>);
  }

  Future<Community> update(String communityId, Map<String, Object?> changes) async {
    final json =
        await _api.patch('/api/v1/communities/${Uri.encodeComponent(communityId)}', body: changes);
    return Community.fromJson(json as Map<String, dynamic>);
  }

  Future<void> delete(String communityId) =>
      _api.delete('/api/v1/communities/${Uri.encodeComponent(communityId)}');

  /// Joins, or requests to join when approval is required. Reload rather than assuming which happened.
  Future<void> join(String communityId, {String? message}) => _api.post(
        '/api/v1/communities/${Uri.encodeComponent(communityId)}/join',
        body: message == null ? null : {'message': message},
      );

  /// Leaves. The owner cannot — ownership must be transferred first, which the server enforces.
  Future<void> leave(String communityId) =>
      _api.post('/api/v1/communities/${Uri.encodeComponent(communityId)}/leave');

  Future<void> transferOwnership(String communityId, String userId) => _api.post(
      '/api/v1/communities/${Uri.encodeComponent(communityId)}/owner',
      body: {'userId': userId});

  // ------------------------------------------------------------------ members

  Future<CursorPage<CommunityMember>> members(String communityId,
      {String? cursor, int limit = 30}) async {
    final json = await _api.get('/api/v1/communities/${Uri.encodeComponent(communityId)}/members',
        query: {'cursor': cursor, 'limit': limit});
    if (json is Map<String, dynamic>) return CursorPage.fromJson(json, CommunityMember.fromJson);
    return CursorPage.fromArray(json, CommunityMember.fromJson);
  }

  Future<void> removeMember(String communityId, String memberId) => _api.delete(
      '/api/v1/communities/${Uri.encodeComponent(communityId)}/members/${Uri.encodeComponent(memberId)}');

  Future<void> setMemberRole(String communityId, String memberId, String role) => _api.put(
      '/api/v1/communities/${Uri.encodeComponent(communityId)}/members/${Uri.encodeComponent(memberId)}/role',
      body: {'role': role});

  // --------------------------------------------------------------------- bans

  /// Bans an account. Removes the membership row in the same transaction — a ban that left somebody
  /// inside would be a label the moderator believes is a control.
  Future<void> ban(String communityId, String userId, {String? reason, DateTime? until}) => _api.post(
        '/api/v1/communities/${Uri.encodeComponent(communityId)}/bans',
        body: {
          'userId': userId,
          'reason': ?reason,
          if (until != null) 'until': until.toUtc().toIso8601String(),
        },
      );

  Future<void> unban(String communityId, String userId) => _api.delete(
      '/api/v1/communities/${Uri.encodeComponent(communityId)}/bans/${Uri.encodeComponent(userId)}');

  Future<List<Map<String, dynamic>>> bans(String communityId, {int limit = 30}) async {
    final json = await _api.get('/api/v1/communities/${Uri.encodeComponent(communityId)}/bans',
        query: {'limit': limit});
    return _array(json).toList(growable: false);
  }

  // -------------------------------------------------------------------- rules

  Future<List<CommunityRule>> rules(String communityId) async {
    final json = await _api.get('/api/v1/communities/${Uri.encodeComponent(communityId)}/rules');
    return _array(json).map(CommunityRule.fromJson).toList(growable: false);
  }

  Future<void> addRule(String communityId, {required String title, String? detail}) => _api.post(
        '/api/v1/communities/${Uri.encodeComponent(communityId)}/rules',
        body: {'title': title, 'detail': ?detail},
      );

  Future<void> updateRule(String communityId, String ruleId, Map<String, Object?> changes) =>
      _api.patch(
          '/api/v1/communities/${Uri.encodeComponent(communityId)}/rules/${Uri.encodeComponent(ruleId)}',
          body: changes);

  /// Removes a rule. The others are deliberately **not** renumbered, because past moderation decisions
  /// cite them by position.
  Future<void> removeRule(String communityId, String ruleId) => _api.delete(
      '/api/v1/communities/${Uri.encodeComponent(communityId)}/rules/${Uri.encodeComponent(ruleId)}');

  // ------------------------------------------------------------ announcements

  Future<List<CommunityAnnouncement>> announcements(String communityId, {int limit = 20}) async {
    final json = await _api.get(
        '/api/v1/communities/${Uri.encodeComponent(communityId)}/announcements',
        query: {'limit': limit});
    return _array(json).map(CommunityAnnouncement.fromJson).toList(growable: false);
  }

  Future<void> postAnnouncement(String communityId, String body) => _api.post(
      '/api/v1/communities/${Uri.encodeComponent(communityId)}/announcements',
      body: {'body': body});

  Future<void> deleteAnnouncement(String communityId, String announcementId) => _api.delete(
      '/api/v1/communities/${Uri.encodeComponent(communityId)}/announcements/${Uri.encodeComponent(announcementId)}');

  // ------------------------------------------------------------------ invites

  /// The API accepts one explicitly chosen person per invitation. Never retry
  /// automatically or infer success from a generic 2xx response.
  Future<String> invite(String communityId, String userId) async {
    final epoch = _api.credentialEpoch;
    final uuid = RegExp(r'^[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$');
    if (!_api.hasSession || !uuid.hasMatch(communityId) || !uuid.hasMatch(userId)) {
      throw _inviteUnconfirmed();
    }
    var complete = false;
    final json = await _api.postExactSession(
      '/api/v1/communities/${Uri.encodeComponent(communityId)}/invites',
      expectedStatus: 201,
      body: {'userId': userId},
      onHeaders: (headers) {
        final type = headers['content-type'];
        complete = type != null && !type.contains(',') &&
            type.split(';').first.trim().toLowerCase() == 'application/json' &&
            !headers.containsKey('content-range');
      },
    );
    if (!complete || !_api.hasSession || epoch != _api.credentialEpoch ||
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
    final json = await _api.readExactSession('/api/v1/communities/invites?limit=$limit',
        onHeaders: (headers) {
      final type = headers['content-type'];
      complete = type != null && !type.contains(',') &&
          type.split(';').first.trim().toLowerCase() == 'application/json' &&
          !headers.containsKey('content-range') && !headers.containsKey('x-next-cursor');
    });
    if (!complete || json is! List) throw const FormatException('Invalid invitations list.');
    final ids = <String>{};
    final invites = <CommunityInvite>[];
    for (final row in json) {
      if (row is! Map<String, dynamic>) throw const FormatException('Invalid invitation.');
      final invite = CommunityInvite.fromJson(row);
      if (!ids.add(invite.inviteId)) throw const FormatException('Duplicate invitation.');
      invites.add(invite);
    }
    return invites;
  }

  /// An unknown count never masquerades as an exact zero.
  Future<int?> invitationCount() async {
    try {
      var complete = false;
      final json = await _api.readExactSession('/api/v1/communities/invites/count', onHeaders: (headers) {
        final type = headers['content-type'];
        complete = type != null && !type.contains(',') &&
            type.split(';').first.trim().toLowerCase() == 'application/json' &&
            !headers.containsKey('content-range');
      });
      if (!complete || json is! Map<String, dynamic>) return null;
      final pending = json['pending'];
      return pending is int && pending >= 0 && pending <= 9007199254740991 ? pending : null;
    } catch (_) {
      return null;
    }
  }

  Future<void> acceptInvite(String inviteId) => _decideInvite(inviteId, 'accept');

  Future<void> declineInvite(String inviteId) => _decideInvite(inviteId, 'decline');

  Future<void> _decideInvite(String inviteId, String decision) async {
    final uuid = RegExp(r'^[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$');
    if (!uuid.hasMatch(inviteId) || !await _api.postExactSessionNoContent(
      '/api/v1/communities/invites/${Uri.encodeComponent(inviteId)}/$decision',
    )) {
      throw _inviteUnconfirmed();
    }
  }

  static ApiException _inviteUnconfirmed() => ApiException(
    status: 409,
    code: 'INVITE_OUTCOME_UNCONFIRMED',
    message: 'The invitation outcome could not be confirmed. Refresh your invitations before retrying.',
  );

  // ----------------------------------------------------------- join requests

  Future<List<CommunityJoinRequest>> joinRequests(String communityId, {int limit = 30}) async {
    final json = await _api.get(
        '/api/v1/communities/${Uri.encodeComponent(communityId)}/join-requests',
        query: {'limit': limit});
    return _array(json).map(CommunityJoinRequest.fromJson).toList(growable: false);
  }

  Future<void> approveJoinRequest(String communityId, String requestId) => _api.post(
      '/api/v1/communities/${Uri.encodeComponent(communityId)}/join-requests/${Uri.encodeComponent(requestId)}/approve');

  Future<void> denyJoinRequest(String communityId, String requestId) => _api.post(
      '/api/v1/communities/${Uri.encodeComponent(communityId)}/join-requests/${Uri.encodeComponent(requestId)}/deny');

  Future<List<CommunityJoinRequest>> myJoinRequests() async {
    final json = await _api.get('/api/v1/communities/join-requests/mine');
    return _array(json).map(CommunityJoinRequest.fromJson).toList(growable: false);
  }

  Future<void> withdrawJoinRequest(String requestId) =>
      _api.delete('/api/v1/communities/join-requests/${Uri.encodeComponent(requestId)}');

  // ----------------------------------------------------------------- logs

  Future<List<Map<String, dynamic>>> moderationLog(String communityId, {int limit = 50}) async {
    final json = await _api.get(
        '/api/v1/communities/${Uri.encodeComponent(communityId)}/moderation-log',
        query: {'limit': limit});
    return _array(json).toList(growable: false);
  }

  Future<CursorPage<Event>> events(String communityId, {String? cursor, int limit = 20}) async {
    final json = await _api.get('/api/v1/communities/${Uri.encodeComponent(communityId)}/events',
        query: {'cursor': cursor, 'limit': limit});
    if (json is Map<String, dynamic>) return CursorPage.fromJson(json, Event.fromJson);
    return CursorPage.fromArray(json, Event.fromJson);
  }

  static CursorPage<Community> _page(Object? json) {
    if (json is Map<String, dynamic>) return CursorPage.fromJson(json, Community.fromJson);
    return CursorPage.fromArray(json, Community.fromJson);
  }

  static Iterable<Map<String, dynamic>> _array(Object? json) {
    final items = json is List
        ? json
        : (json is Map<String, dynamic> ? (json['items'] as List<dynamic>? ?? const []) : const []);
    return items.whereType<Map<String, dynamic>>();
  }
}

/// Events.
class EventService {
  EventService(this._api);

  final NexoraApiClient _api;

  Future<CursorPage<Event>> discover({String? cursor, int limit = 20}) async {
    final json = await _api.get('/api/v1/events', query: {'cursor': cursor, 'limit': limit});
    return _page(json);
  }

  Future<CursorPage<Event>> mine({String? cursor, int limit = 20}) async {
    final json = await _api.get('/api/v1/events/mine', query: {'cursor': cursor, 'limit': limit});
    return _page(json);
  }

  Future<List<Event>> invitations() async {
    final json = await _api.get('/api/v1/events/invitations');
    final items = json is List
        ? json
        : (json is Map<String, dynamic> ? (json['items'] as List<dynamic>? ?? const []) : const []);
    return items.whereType<Map<String, dynamic>>().map(Event.fromJson).toList(growable: false);
  }

  Future<Event> byId(String eventId) async {
    final json = await _api.get('/api/v1/events/${Uri.encodeComponent(eventId)}');
    return Event.fromJson(json as Map<String, dynamic>);
  }

  Future<Event> create({
    required String title,
    required DateTime startsAt,
    DateTime? endsAt,
    String? description,
    String visibility = 'PUBLIC',
    bool online = false,
    String? onlineUrl,
    String? locationName,
    double? locationLat,
    double? locationLon,
    String? timezone,
    String? communityId,
    String? coverMediaId,
  }) async {
    final json = await _api.post('/api/v1/events', body: {
      'title': title,
      'startsAt': startsAt.toUtc().toIso8601String(),
      'visibility': visibility,
      'online': online,
      if (endsAt != null) 'endsAt': endsAt.toUtc().toIso8601String(),
      'description': ?description,
      'onlineUrl': ?onlineUrl,
      'locationName': ?locationName,
      'locationLat': ?locationLat,
      'locationLon': ?locationLon,
      'timezone': ?timezone,
      'communityId': ?communityId,
      'coverMediaId': ?coverMediaId,
    });
    return Event.fromJson(json as Map<String, dynamic>);
  }

  Future<Event> update(String eventId, Map<String, Object?> changes) async {
    final json = await _api.patch('/api/v1/events/${Uri.encodeComponent(eventId)}', body: changes);
    return Event.fromJson(json as Map<String, dynamic>);
  }

  /// Answers an event.
  ///
  /// Returns the reloaded event, and the caller **must** render from it rather than from optimistic
  /// local state: the joining link is withheld from anybody who has not answered `GOING`, so a client
  /// that flips its own state and reuses a link it already held would leak it after a withdrawal.
  Future<Event> rsvp(String eventId, String response) async {
    // `status`, as `RsvpRequest` names it. This sent `response`, which the server's @NotNull refused with a 400 on
    // every tap, so no answer could be given from the app.
    final json = await _api
        .post('/api/v1/events/${Uri.encodeComponent(eventId)}/rsvp', body: {'status': response});
    return Event.fromJson(json as Map<String, dynamic>);
  }

  /// Cancels an event. The reason is required (`CancelRequest.reason` is `@NotBlank`, at most 500 characters) and is
  /// shown to everybody who answered — which is the point of cancelling rather than deleting.
  Future<void> cancel(String eventId, {required String reason}) => _api.post(
        '/api/v1/events/${Uri.encodeComponent(eventId)}/cancel',
        body: {'reason': reason},
      );

  /// The first page of the roster, for the inline list on the event screen. Host and co-hosts only; 404 to
  /// anybody else.
  Future<List<EventAttendee>> attendees(String eventId, {String? status, int limit = 50}) async =>
      (await roster(eventId, status: status, limit: limit)).items;

  /// One page of the roster, filtered by answer (`GOING` | `INTERESTED` | `NOT_GOING`) and paged by cursor. The
  /// cursor is bound to the caller and the filter, so a new filter starts from the top.
  Future<CursorPage<EventAttendee>> roster(String eventId,
      {String? status, String? cursor, int limit = 50}) async {
    final json = await _api.get('/api/v1/events/${Uri.encodeComponent(eventId)}/attendees', query: {
      'limit': limit,
      'status': ?status,
      'cursor': ?cursor,
    });
    return CursorPage.fromJson(json as Map<String, dynamic>, EventAttendee.fromJson);
  }

  Future<void> invite(String eventId, List<String> userIds) => _api
      .post('/api/v1/events/${Uri.encodeComponent(eventId)}/invites', body: {'userIds': userIds});

  Future<void> addCohost(String eventId, String userId) => _api
      .post('/api/v1/events/${Uri.encodeComponent(eventId)}/cohosts', body: {'userId': userId});

  Future<void> removeCohost(String eventId, String userId) => _api.delete(
      '/api/v1/events/${Uri.encodeComponent(eventId)}/cohosts/${Uri.encodeComponent(userId)}');

  static CursorPage<Event> _page(Object? json) {
    if (json is Map<String, dynamic>) return CursorPage.fromJson(json, Event.fromJson);
    return CursorPage.fromArray(json, Event.fromJson);
  }
}
