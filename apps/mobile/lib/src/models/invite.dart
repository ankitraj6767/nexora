import 'media.dart';

/// Where an invite link stands — `InviteService.InviteView.status`, derived by the server.
enum InviteStatus {
  active,
  revoked,
  expired,
  exhausted,

  /// A value this build does not know yet. Shown neutrally rather than guessed at.
  unknown;

  static InviteStatus parse(String? value) => switch (value) {
        'ACTIVE' => InviteStatus.active,
        'REVOKED' => InviteStatus.revoked,
        'EXPIRED' => InviteStatus.expired,
        'EXHAUSTED' => InviteStatus.exhausted,
        _ => InviteStatus.unknown,
      };
}

/// One of the viewer's own invite links — a row of `GET /api/v1/invites`. Never carries the token: only
/// its hash is stored, so the link itself exists on the device that created it and nowhere else.
class Invite {
  const Invite({
    required this.id,
    required this.useCount,
    required this.status,
    required this.createdAt,
    this.maxUses,
    this.expiresAt,
    this.revokedAt,
  });

  final String id;

  /// Null means unlimited.
  final int? maxUses;

  /// Accounts that joined through it *and verified*. A registration alone is not counted.
  final int useCount;
  final DateTime? expiresAt;
  final DateTime? revokedAt;
  final DateTime createdAt;
  final InviteStatus status;

  /// Only a live link can be revoked meaningfully; the route is idempotent, but offering the control on a
  /// dead one would be a button that changes nothing.
  bool get canRevoke => status == InviteStatus.active;

  Invite revoked(DateTime at) => Invite(
        id: id,
        maxUses: maxUses,
        useCount: useCount,
        expiresAt: expiresAt,
        revokedAt: at,
        createdAt: createdAt,
        status: InviteStatus.revoked,
      );

  factory Invite.fromJson(Map<String, dynamic> json) => Invite(
        id: json['id'] as String,
        maxUses: (json['maxUses'] as num?)?.toInt(),
        useCount: (json['useCount'] as num?)?.toInt() ?? 0,
        expiresAt: DateTime.tryParse(json['expiresAt'] as String? ?? ''),
        revokedAt: DateTime.tryParse(json['revokedAt'] as String? ?? ''),
        createdAt: DateTime.tryParse(json['createdAt'] as String? ?? '') ?? DateTime.now(),
        status: InviteStatus.parse(json['status'] as String?),
      );
}

/// `POST /api/v1/invites` → `{token, invite}`. The token is in this response and never again.
class CreatedInvite {
  const CreatedInvite({required this.token, required this.invite});

  final String token;
  final Invite invite;

  factory CreatedInvite.fromJson(Map<String, dynamic> json) => CreatedInvite(
        token: json['token'] as String,
        invite: Invite.fromJson(json['invite'] as Map<String, dynamic>),
      );

  /// Never prints the token.
  @override
  String toString() => 'CreatedInvite(${invite.id}, token withheld)';
}

/// The anonymous landing card for a link — `GET /api/v1/invites/{token}`.
///
/// [handle] and [avatar] are null unless the inviter's profile is visible to signed-out readers;
/// [displayName] is always present, because handing out a link is the inviter choosing to be named.
class InvitePreview {
  const InvitePreview({required this.displayName, this.handle, this.avatar});

  final String displayName;
  final String? handle;
  final MediaAsset? avatar;

  factory InvitePreview.fromJson(Map<String, dynamic> json) {
    final avatar = json['avatar'];
    return InvitePreview(
      displayName: json['displayName'] as String? ?? '',
      handle: json['handle'] as String?,
      avatar: avatar is Map<String, dynamic> && avatar['id'] is String ? MediaAsset.fromJson(avatar) : null,
    );
  }
}
