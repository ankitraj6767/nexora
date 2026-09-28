import '../config/environment.dart';
import '../core/api_client.dart';
import '../models/cursor_page.dart';
import '../models/invite.dart';

/// Invite links: the owner's routes (`/api/v1/invites`, `users:invite:write:own`) and the anonymous
/// preview a link opens to (`GET /api/v1/invites/{token}`).
class InviteService {
  InviteService(this._api);

  final NexoraApiClient _api;

  /// Mints a link. [maxUses] 1–1000 or null for unlimited; [expiresAt] between an hour and a year ahead, or
  /// null for none. 20 a day — a 429 past that. The token in the answer is shown once and never again.
  Future<CreatedInvite> create({int? maxUses, DateTime? expiresAt}) async {
    final json = await _api.post('/api/v1/invites', body: {
      'maxUses': ?maxUses,
      if (expiresAt != null) 'expiresAt': expiresAt.toUtc().toIso8601String(),
    });
    return CreatedInvite.fromJson(json as Map<String, dynamic>);
  }

  /// The viewer's links, newest first, with use counts.
  Future<CursorPage<Invite>> mine({String? cursor, int limit = 20}) async {
    final json = await _api.get('/api/v1/invites', query: {'cursor': cursor, 'limit': limit});
    return CursorPage.fromJson(json as Map<String, dynamic>, Invite.fromJson);
  }

  /// Revokes a link. Idempotent; from then on it previews and redeems like a link that never existed.
  Future<void> revoke(String inviteId) =>
      _api.delete('/api/v1/invites/${Uri.encodeComponent(inviteId)}');

  /// The landing card for [token]. Every dead link — unknown, revoked, expired, used up, or an inviter who
  /// is no longer active — is the same 404.
  Future<InvitePreview> preview(String token) async {
    final json = await _api.get('/api/v1/invites/${Uri.encodeComponent(token)}');
    return InvitePreview.fromJson(json as Map<String, dynamic>);
  }
}

/// The shareable link for an invite token.
///
/// A web URL rather than a custom scheme, for the same reason as `postWebUri`: it is pasted into other
/// apps, where only a web address works. The web client's join route is `/join/{token}`, and this app
/// routes the same path (`/join/:token`) when it is opened with it.
Uri inviteWebUri(String token) =>
    Uri.parse('${Environment.webBaseUrl}/join/${Uri.encodeComponent(token)}');
