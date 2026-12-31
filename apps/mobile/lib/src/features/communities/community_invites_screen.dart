import 'dart:async';

import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../core/api_exception.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../models/community.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/format.dart';
import '../../widgets/states.dart';

/// Community invitations, and the viewer's own outstanding join requests.
///
/// Declining is confirmed, because a declined invitation blocks a re-invite from **anybody** in that
/// community — it is a durable "no" rather than a dismissal, and somebody tapping it to clear a badge
/// should know that.
class CommunityInvitesScreen extends StatefulWidget {
  const CommunityInvitesScreen({super.key});

  @override
  State<CommunityInvitesScreen> createState() => _CommunityInvitesScreenState();
}

class _CommunityInvitesScreenState extends State<CommunityInvitesScreen> {
  List<CommunityInvite> _invites = const [];
  List<CommunityJoinRequest> _requests = const [];
  Object? _error;
  Object? _requestsError;
  bool _loading = true;
  final _busy = <String>{};
  late final Services _services;
  late int _scopeSession;
  String? _scopeOwner;
  int _loadSequence = 0;
  StreamSubscription<void>? _credentials;

  bool get _ownsScope =>
      _scopeOwner != null &&
      _scopeOwner == _services.session.profileCacheOwner &&
      _scopeSession == _services.api.sessionGeneration;

  bool _ownsRow(String? owner, int session) =>
      mounted && _ownsScope && owner == _scopeOwner && session == _scopeSession;

  void _syncScope() {
    final owner = _services.session.profileCacheOwner;
    final session = _services.api.sessionGeneration;
    if (!mounted || (_scopeOwner == owner && _scopeSession == session)) return;
    _scopeOwner = owner;
    _scopeSession = session;
    _loadSequence++;
    setState(() {
      _invites = const [];
      _requests = const [];
      _busy.clear();
      _error = null;
      _requestsError = null;
      _loading = true;
    });
    if (owner != null) _load();
  }

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _scopeOwner = _services.session.profileCacheOwner;
    _scopeSession = _services.api.sessionGeneration;
    _services.session.addListener(_syncScope);
    _credentials = _services.api.credentialEpochChanges.listen(
      (_) => _syncScope(),
    );
    _load();
  }

  @override
  void dispose() {
    _services.session.removeListener(_syncScope);
    _credentials?.cancel();
    super.dispose();
  }

  Future<void> _load() async {
    if (!_ownsScope) return;
    final sequence = ++_loadSequence;
    bool current() => mounted && _ownsScope && sequence == _loadSequence;
    setState(() {
      _loading = true;
      _error = null;
      _requestsError = null;
    });
    try {
      final invites = await _services.communities.invitations();
      if (!current()) return;
      var requests = <CommunityJoinRequest>[];
      Object? requestsError;
      try {
        requests = await _services.communities.myJoinRequests();
      } catch (error) {
        requestsError = error;
      }
      if (!current()) return;
      setState(() {
        _invites = invites;
        _requests = requests;
        _requestsError = requestsError;
        _loading = false;
      });
    } catch (error) {
      if (!current()) return;
      setState(() {
        _error = error;
        _loading = false;
      });
    }
  }

  Future<void> _act(
    String key,
    Future<void> Function() action,
    String success, {
    required String? owner,
    required int session,
    bool invitationDecision = false,
  }) async {
    if (!_ownsRow(owner, session) ||
        _busy.contains(key) ||
        (invitationDecision && !_invites.any((row) => row.inviteId == key))) {
      return;
    }
    setState(() => _busy.add(key));
    try {
      await action();
      if (!_ownsRow(owner, session)) return;
      await _load();
      if (mounted && _ownsRow(owner, session)) showMessage(context, success);
    } catch (error) {
      if (!_ownsRow(owner, session)) return;
      // Opposing decisions or a lost/unconfirmed response never imply success.
      // Refresh only the caller's own invitation tray; do not replay a POST
      // or probe a private community target.
      if (invitationDecision &&
          error is ApiException &&
          (error.status == 409 ||
              error.status == 404 ||
              error.isNetwork ||
              error.code == 'UNCONFIRMED' ||
              error.status >= 500)) {
        await _load();
        if (!_ownsRow(owner, session)) return;
      }
      if (mounted && _ownsRow(owner, session)) {
        showMessage(context, describeError(error), isError: true);
      }
    } finally {
      if (_ownsRow(owner, session)) setState(() => _busy.remove(key));
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final services = _services;
    final owner = _scopeOwner;
    final session = _scopeSession;
    final isEmpty =
        _invites.isEmpty && _requests.isEmpty && _requestsError == null;

    return Scaffold(
      appBar: AppBar(title: Text(l10n.communitiesInvitations)),
      body: !_ownsScope || _loading
          ? const LoadingState()
          : _error != null
          ? ErrorStateView(error: _error!, onRetry: _load)
          : isEmpty
          ? EmptyStateView(
              title: l10n.communityInvitesEmptyTitle,
              message: l10n.communityInvitesEmptyBody,
              icon: Icons.mail_outline,
            )
          : RefreshIndicator(
              onRefresh: _load,
              child: ListView(
                children: [
                  if (_invites.isNotEmpty)
                    SettingsSection(
                      title: l10n.communitiesInvitations,
                      children: [
                        for (final invite in _invites)
                          Material(
                            type: MaterialType.transparency,
                            child: ListTile(
                              onTap: invite.mayOpenPreview
                                  ? () {
                                      if (_ownsRow(owner, session)) {
                                        context.push(
                                          '/c/${Uri.encodeComponent(invite.communityId)}',
                                        );
                                      }
                                    }
                                  : null,
                              leading: Container(
                                width: 40,
                                height: 40,
                                alignment: Alignment.center,
                                decoration: BoxDecoration(
                                  color: colors.surfaceSunken,
                                  borderRadius: BorderRadius.circular(Radii.md),
                                ),
                                child: Icon(
                                  Icons.groups_outlined,
                                  size: 19,
                                  color: colors.textMuted,
                                ),
                              ),
                              title: Text(
                                invite.communityName,
                                style: const TextStyle(
                                  fontSize: 14,
                                  fontWeight: FontWeight.w600,
                                ),
                              ),
                              subtitle: Text(
                                [
                                  if (invite.inviterHandle != null)
                                    l10n.communityInvitesInvitedBy(
                                      '@${invite.inviterHandle}',
                                    ),
                                  l10n.communityListMemberCount(
                                    invite.communityMemberCount,
                                    compactCount(invite.communityMemberCount),
                                  ),
                                  switch (invite.communityVisibility) {
                                    'PRIVATE' =>
                                      l10n.communitySettingsVisibilityPrivate,
                                    'RESTRICTED' =>
                                      l10n.communitySettingsVisibilityRestricted,
                                    _ => l10n.communitySettingsVisibilityPublic,
                                  },
                                  relativeTime(invite.createdAt),
                                ].where((part) => part.isNotEmpty).join(' · '),
                                style: TextStyle(
                                  color: colors.textMuted,
                                  fontSize: 12,
                                ),
                              ),
                              trailing: _busy.contains(invite.inviteId)
                                  ? const SizedBox(
                                      width: 18,
                                      height: 18,
                                      child: CircularProgressIndicator(
                                        strokeWidth: 2,
                                      ),
                                    )
                                  : Row(
                                      mainAxisSize: MainAxisSize.min,
                                      children: [
                                        FilledButton(
                                          onPressed: () => _act(
                                            invite.inviteId,
                                            () => services.communities
                                                .acceptInvite(invite.inviteId),
                                            l10n.communityInvitesJoined,
                                            owner: owner,
                                            session: session,
                                            invitationDecision: true,
                                          ),
                                          style: FilledButton.styleFrom(
                                            minimumSize: const Size(0, 32),
                                            padding: const EdgeInsets.symmetric(
                                              horizontal: Space.x12,
                                            ),
                                            textStyle: const TextStyle(
                                              fontSize: 13,
                                            ),
                                          ),
                                          child: Text(l10n.actionJoin),
                                        ),
                                        IconButton(
                                          onPressed: () async {
                                            final ok = await confirmDestructive(
                                              context,
                                              title: l10n
                                                  .communityInvitesDeclineTitle,
                                              message: l10n
                                                  .communityInvitesDeclineBody,
                                              confirmLabel:
                                                  l10n.requestsDecline,
                                              cancelLabel: l10n.actionCancel,
                                            );
                                            if (!ok ||
                                                !_ownsRow(owner, session)) {
                                              return;
                                            }
                                            await _act(
                                              invite.inviteId,
                                              () => services.communities
                                                  .declineInvite(
                                                    invite.inviteId,
                                                  ),
                                              l10n.communityInvitesDeclined,
                                              owner: owner,
                                              session: session,
                                              invitationDecision: true,
                                            );
                                          },
                                          icon: const Icon(Icons.close),
                                          iconSize: 18,
                                          tooltip: l10n.requestsDecline,
                                        ),
                                      ],
                                    ),
                            ),
                          ),
                      ],
                    ),
                  if (_requestsError != null)
                    SettingsSection(
                      title: l10n.communityInvitesYourRequests,
                      children: [
                        NoticeBanner(
                          message: describeError(_requestsError!),
                          onAction: _load,
                          actionLabel: l10n.actionRetry,
                        ),
                      ],
                    ),
                  if (_requests.isNotEmpty)
                    SettingsSection(
                      title: l10n.communityInvitesYourRequests,
                      children: [
                        for (final request in _requests)
                          ListTile(
                            title: Text(
                              request.communityName ??
                                  l10n.communityInvitesUnnamed,
                              style: const TextStyle(fontSize: 14),
                            ),
                            subtitle: Text(
                              l10n.communityInvitesWaiting(
                                relativeTime(request.createdAt),
                              ),
                              style: TextStyle(
                                color: colors.textMuted,
                                fontSize: 12,
                              ),
                            ),
                            trailing: TextButton(
                              onPressed: () => _act(
                                request.requestId,
                                () => services.communities.withdrawJoinRequest(
                                  request.requestId,
                                ),
                                l10n.communityInvitesWithdrawn,
                                owner: owner,
                                session: session,
                              ),
                              child: Text(l10n.communityInvitesWithdraw),
                            ),
                          ),
                      ],
                    ),
                  const SizedBox(height: Space.x32),
                ],
              ),
            ),
    );
  }
}
