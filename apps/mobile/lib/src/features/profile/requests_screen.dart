import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/user_summary.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../widgets/avatar.dart';
import '../../widgets/states.dart';

/// Friend requests and follow requests, incoming and outgoing.
///
/// Four lists on one screen because they are one question — "who is waiting on me, and who am I waiting
/// on" — and splitting them across tabs hides the outgoing ones, which is where a user goes to cancel a
/// request they regret.
class RequestsScreen extends StatefulWidget {
  const RequestsScreen({super.key});

  @override
  State<RequestsScreen> createState() => _RequestsScreenState();
}

class _RequestsScreenState extends State<RequestsScreen> {
  List<FriendRequest> _incoming = const [];
  List<FriendRequest> _outgoing = const [];
  List<FollowRequest> _follows = const [];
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
      final results = await Future.wait([
        services.social.incomingFriendRequests(),
        services.social.outgoingFriendRequests(),
        // Follow requests only exist for accounts that require approval, so an empty list is the normal
        // case rather than a failure.
        services.social.followRequests().catchError((_) => <FollowRequest>[]),
      ]);
      if (!mounted) return;
      setState(() {
        _incoming = results[0] as List<FriendRequest>;
        _outgoing = results[1] as List<FriendRequest>;
        _follows = results[2] as List<FollowRequest>;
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
    final services = NexoraScope.of(context);
    final isEmpty = _incoming.isEmpty && _outgoing.isEmpty && _follows.isEmpty;

    return Scaffold(
      appBar: AppBar(title: Text(l10n.requestsTitle)),
      body: _loading
          ? const LoadingState()
          : _error != null
              ? ErrorStateView(error: _error!, onRetry: _load)
              : isEmpty
                  ? EmptyStateView(
                      title: l10n.requestsNone,
                      message: l10n.followRequestsEmptyBody,
                      icon: Icons.person_add_alt_outlined,
                    )
                  : RefreshIndicator(
                      onRefresh: _load,
                      child: ListView(
                        children: [
                          if (_incoming.isNotEmpty) ...[
                            _SectionHeader(label: l10n.requestsFriends, count: _incoming.length),
                            for (final request in _incoming)
                              _RequestRow(
                                title: request.title,
                                seed: request.userId,
                                handle: request.handle,
                                note: request.note,
                                busy: _busy.contains(request.requestId),
                                primaryLabel: l10n.requestsAccept,
                                onPrimary: () => _act(
                                  request.requestId,
                                  () => services.social.acceptFriendRequest(request.requestId),
                                  l10n.followRequestsNowFriends,
                                ),
                                secondaryLabel: l10n.requestsDecline,
                                onSecondary: () => _act(
                                  request.requestId,
                                  () => services.social.declineFriendRequest(request.requestId),
                                  l10n.followRequestsDeclined,
                                ),
                              ),
                          ],
                          if (_follows.isNotEmpty) ...[
                            _SectionHeader(label: l10n.requestsFollows, count: _follows.length),
                            for (final request in _follows)
                              _RequestRow(
                                title: request.title,
                                seed: request.userId,
                                handle: request.handle,
                                busy: _busy.contains(request.followId),
                                primaryLabel: l10n.communityModerationApprove,
                                onPrimary: () => _act(
                                  request.followId,
                                  () => services.social.approveFollowRequest(request.followId),
                                  l10n.communityModerationApproved,
                                ),
                                secondaryLabel: l10n.communityModerationDeny,
                                onSecondary: () => _act(
                                  request.followId,
                                  () => services.social.denyFollowRequest(request.followId),
                                  l10n.communityModerationDenied,
                                ),
                              ),
                          ],
                          if (_outgoing.isNotEmpty) ...[
                            _SectionHeader(label: l10n.followRequestsSent),
                            for (final request in _outgoing)
                              _RequestRow(
                                title: request.title,
                                seed: request.userId,
                                handle: request.handle,
                                busy: _busy.contains(request.requestId),
                                secondaryLabel: l10n.actionCancel,
                                onSecondary: () => _act(
                                  request.requestId,
                                  () => services.social.cancelFriendRequest(request.requestId),
                                  l10n.followRequestsCancelled,
                                ),
                              ),
                          ],
                          const SizedBox(height: Space.x24),
                        ],
                      ),
                    ),
    );
  }
}

class _SectionHeader extends StatelessWidget {
  const _SectionHeader({required this.label, this.count});

  final String label;
  final int? count;

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    return Padding(
      padding: const EdgeInsetsDirectional.fromSTEB(Space.x16, Space.x20, Space.x16, Space.x8),
      child: Text(
        count == null ? label : L10n.of(context).communityModerationTabWithCount(label, count!),
        style: TextStyle(
          color: colors.textSubtle,
          fontSize: 11,
          fontWeight: FontWeight.w600,
          letterSpacing: 0.6,
        ),
      ),
    );
  }
}

class _RequestRow extends StatelessWidget {
  const _RequestRow({
    required this.title,
    required this.seed,
    this.handle,
    this.note,
    required this.busy,
    this.primaryLabel,
    this.onPrimary,
    this.secondaryLabel,
    this.onSecondary,
  });

  final String title;
  final String seed;
  final String? handle;
  final String? note;
  final bool busy;
  final String? primaryLabel;
  final VoidCallback? onPrimary;
  final String? secondaryLabel;
  final VoidCallback? onSecondary;

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: Space.x16, vertical: Space.x12),
      decoration: BoxDecoration(
        border: Border(bottom: BorderSide(color: colors.border)),
      ),
      child: Row(
        children: [
          GestureDetector(
            onTap: () => context.push('/u/${handle ?? seed}'),
            child: Avatar(label: title, seed: seed),
          ),
          const SizedBox(width: Space.x12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  title,
                  style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 14),
                  overflow: TextOverflow.ellipsis,
                ),
                if (handle != null)
                  Text(
                    '@$handle',
                    style: TextStyle(color: colors.textMuted, fontSize: 12),
                    overflow: TextOverflow.ellipsis,
                  ),
                if (note != null && note!.isNotEmpty)
                  Padding(
                    padding: const EdgeInsets.only(top: Space.x4),
                    child: Text(
                      note!,
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(color: colors.textMuted, fontSize: 12, height: 1.3),
                    ),
                  ),
              ],
            ),
          ),
          if (busy)
            const Padding(
              padding: EdgeInsets.symmetric(horizontal: Space.x12),
              child: SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2)),
            )
          else ...[
            if (primaryLabel != null)
              FilledButton(
                onPressed: onPrimary,
                style: FilledButton.styleFrom(
                  minimumSize: const Size(0, 34),
                  padding: const EdgeInsets.symmetric(horizontal: Space.x12),
                  textStyle: const TextStyle(fontSize: 13, fontWeight: FontWeight.w600),
                ),
                child: Text(primaryLabel!),
              ),
            if (secondaryLabel != null) ...[
              const SizedBox(width: Space.x6),
              OutlinedButton(
                onPressed: onSecondary,
                style: OutlinedButton.styleFrom(
                  minimumSize: const Size(0, 34),
                  padding: const EdgeInsets.symmetric(horizontal: Space.x12),
                  textStyle: const TextStyle(fontSize: 13),
                ),
                child: Text(secondaryLabel!),
              ),
            ],
          ],
        ],
      ),
    );
  }
}
