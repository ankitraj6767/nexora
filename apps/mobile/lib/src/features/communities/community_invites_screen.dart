import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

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
  bool _loading = true;
  final _busy = <String>{};

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    final services = NexoraScope.of(context);
    try {
      final invites = await services.communities.invitations();
      final requests =
          await services.communities.myJoinRequests().catchError((_) => <CommunityJoinRequest>[]);
      if (!mounted) return;
      setState(() {
        _invites = invites;
        _requests = requests;
        _loading = false;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _error = error;
        _loading = false;
      });
    }
  }

  Future<void> _act(String key, Future<void> Function() action, String success) async {
    setState(() => _busy.add(key));
    try {
      await action();
      await _load();
      if (mounted) showMessage(context, success);
    } catch (error) {
      if (mounted) showMessage(context, describeError(error), isError: true);
    } finally {
      if (mounted) setState(() => _busy.remove(key));
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final services = NexoraScope.of(context);
    final isEmpty = _invites.isEmpty && _requests.isEmpty;

    return Scaffold(
      appBar: AppBar(title: Text(l10n.communitiesInvitations)),
      body: _loading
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
                                  ListTile(
                                    onTap: () => context.push('/c/${invite.communityId}'),
                                    leading: Container(
                                      width: 40,
                                      height: 40,
                                      alignment: Alignment.center,
                                      decoration: BoxDecoration(
                                        color: colors.surfaceSunken,
                                        borderRadius: BorderRadius.circular(Radii.md),
                                      ),
                                      child: Icon(Icons.groups_outlined,
                                          size: 19, color: colors.textMuted),
                                    ),
                                    title: Text(
                                      invite.communityName ?? l10n.communityInvitesUnnamed,
                                      style: const TextStyle(
                                          fontSize: 14, fontWeight: FontWeight.w600),
                                    ),
                                    subtitle: Text(
                                      [
                                        if (invite.inviterDisplayName != null)
                                          l10n.communityInvitesInvitedBy(invite.inviterDisplayName!),
                                        relativeTime(invite.createdAt),
                                      ].where((part) => part.isNotEmpty).join(' · '),
                                      style: TextStyle(color: colors.textMuted, fontSize: 12),
                                    ),
                                    trailing: _busy.contains(invite.inviteId)
                                        ? const SizedBox(
                                            width: 18,
                                            height: 18,
                                            child: CircularProgressIndicator(strokeWidth: 2))
                                        : Row(
                                            mainAxisSize: MainAxisSize.min,
                                            children: [
                                              FilledButton(
                                                onPressed: () => _act(
                                                  invite.inviteId,
                                                  () => services.communities
                                                      .acceptInvite(invite.inviteId),
                                                  l10n.communityInvitesJoined,
                                                ),
                                                style: FilledButton.styleFrom(
                                                  minimumSize: const Size(0, 32),
                                                  padding: const EdgeInsets.symmetric(
                                                      horizontal: Space.x12),
                                                  textStyle: const TextStyle(fontSize: 13),
                                                ),
                                                child: Text(l10n.actionJoin),
                                              ),
                                              IconButton(
                                                onPressed: () async {
                                                  final ok = await confirmDestructive(
                                                    context,
                                                    title: l10n.communityInvitesDeclineTitle,
                                                    message: l10n.communityInvitesDeclineBody,
                                                    confirmLabel: l10n.requestsDecline,
                                                    cancelLabel: l10n.actionCancel,
                                                  );
                                                  if (!ok) return;
                                                  await _act(
                                                    invite.inviteId,
                                                    () => services.communities
                                                        .declineInvite(invite.inviteId),
                                                    l10n.communityInvitesDeclined,
                                                  );
                                                },
                                                icon: const Icon(Icons.close),
                                                iconSize: 18,
                                                tooltip: l10n.requestsDecline,
                                              ),
                                            ],
                                          ),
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
                                      request.communityName ?? l10n.communityInvitesUnnamed,
                                      style: const TextStyle(fontSize: 14),
                                    ),
                                    subtitle: Text(
                                      l10n.communityInvitesWaiting(relativeTime(request.createdAt)),
                                      style: TextStyle(color: colors.textMuted, fontSize: 12),
                                    ),
                                    trailing: TextButton(
                                      onPressed: () => _act(
                                        request.requestId,
                                        () => services.communities
                                            .withdrawJoinRequest(request.requestId),
                                        l10n.communityInvitesWithdrawn,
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
