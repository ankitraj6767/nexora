import 'package:flutter/material.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/community.dart';
import '../../models/post.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/format.dart';
import '../../widgets/avatar.dart';
import '../../widgets/states.dart';
import '../home/post_card.dart';

/// Community moderation: the post queue, join requests, bans and the log.
///
/// Four tabs because they are four different jobs with four different urgencies, and a single merged queue
/// would bury a join request under a week of post approvals.
class CommunityModerationScreen extends StatefulWidget {
  const CommunityModerationScreen({super.key, required this.communityId});

  final String communityId;

  @override
  State<CommunityModerationScreen> createState() => _CommunityModerationScreenState();
}

class _CommunityModerationScreenState extends State<CommunityModerationScreen> {
  List<Post> _pending = const [];
  List<CommunityJoinRequest> _requests = const [];
  List<Map<String, dynamic>> _bans = const [];
  List<Map<String, dynamic>> _log = const [];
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
      // Each is independently refusable depending on the viewer's exact role, so one failing must not blank
      // the other three.
      final pending = await services.posts
          .communityPending(widget.communityId)
          .catchError((_) => <Post>[]);
      final requests = await services.communities
          .joinRequests(widget.communityId)
          .catchError((_) => <CommunityJoinRequest>[]);
      final bans =
          await services.communities.bans(widget.communityId).catchError((_) => <Map<String, dynamic>>[]);
      final log = await services.communities
          .moderationLog(widget.communityId)
          .catchError((_) => <Map<String, dynamic>>[]);

      if (!mounted) return;
      setState(() {
        _pending = pending;
        _requests = requests;
        _bans = bans;
        _log = log;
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

    if (_loading) {
      return Scaffold(
        appBar: AppBar(title: Text(l10n.communitiesModeration)),
        body: const LoadingState(),
      );
    }
    if (_error != null) {
      return Scaffold(
        appBar: AppBar(title: Text(l10n.communitiesModeration)),
        body: ErrorStateView(error: _error!, onRetry: _load),
      );
    }

    return DefaultTabController(
      length: 4,
      child: Scaffold(
        appBar: AppBar(
          title: Text(l10n.communitiesModeration),
          bottom: TabBar(
            isScrollable: true,
            tabs: [
              Tab(
                text: _pending.isEmpty
                    ? l10n.profilePosts
                    : l10n.communityModerationTabWithCount(l10n.profilePosts, _pending.length),
              ),
              Tab(
                text: _requests.isEmpty
                    ? l10n.requestsTitle
                    : l10n.communityModerationTabWithCount(l10n.requestsTitle, _requests.length),
              ),
              Tab(text: l10n.communityModerationTabBans),
              Tab(text: l10n.communityModerationTabLog),
            ],
          ),
        ),
        body: TabBarView(
          children: [
            // Held posts
            _pending.isEmpty
                ? EmptyStateView(
                    title: l10n.communityModerationPostsEmptyTitle,
                    message: l10n.communityModerationPostsEmptyBody,
                    icon: Icons.fact_check_outlined,
                  )
                : ListView(
                    children: [
                      for (final post in _pending)
                        Column(
                          children: [
                            PostCard(post: post, isDetail: true, onChanged: () {}),
                            Padding(
                              padding: const EdgeInsetsDirectional.fromSTEB(
                                  Space.x16, 0, Space.x16, Space.x16),
                              child: _busy.contains(post.id)
                                  ? const Center(
                                      child: SizedBox(
                                        width: 18,
                                        height: 18,
                                        child: CircularProgressIndicator(strokeWidth: 2),
                                      ),
                                    )
                                  : Row(
                                      children: [
                                        Expanded(
                                          child: FilledButton(
                                            onPressed: () => _act(
                                              post.id,
                                              () => services.posts.approveCommunityPost(
                                                  widget.communityId, post.id),
                                              l10n.communityModerationApproved,
                                            ),
                                            child: Text(l10n.communityModerationApprove),
                                          ),
                                        ),
                                        const SizedBox(width: Space.x8),
                                        Expanded(
                                          child: OutlinedButton(
                                            onPressed: () => _act(
                                              post.id,
                                              () => services.posts.rejectCommunityPost(
                                                  widget.communityId, post.id),
                                              l10n.communityModerationRejected,
                                            ),
                                            child: Text(l10n.communityModerationReject),
                                          ),
                                        ),
                                      ],
                                    ),
                            ),
                          ],
                        ),
                    ],
                  ),
            // Join requests
            _requests.isEmpty
                ? EmptyStateView(
                    title: l10n.communityModerationRequestsEmptyTitle,
                    message: l10n.communityModerationRequestsEmptyBody,
                    icon: Icons.person_add_alt_outlined,
                  )
                : ListView(
                    children: [
                      for (final request in _requests)
                        ListTile(
                          leading: Avatar(label: request.title, seed: request.userId),
                          title: Text(request.title, style: const TextStyle(fontSize: 14)),
                          subtitle: Text(
                            [
                              if (request.handle != null) '@${request.handle}',
                              relativeTime(request.createdAt),
                              if (request.message != null && request.message!.isNotEmpty)
                                request.message!,
                            ].where((part) => part.isNotEmpty).join(' · '),
                            style: TextStyle(color: context.colors.textMuted, fontSize: 12),
                          ),
                          trailing: _busy.contains(request.requestId)
                              ? const SizedBox(
                                  width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2))
                              : Row(
                                  mainAxisSize: MainAxisSize.min,
                                  children: [
                                    IconButton(
                                      onPressed: () => _act(
                                        request.requestId,
                                        () => services.communities.approveJoinRequest(
                                            widget.communityId, request.requestId),
                                        l10n.communityModerationApproved,
                                      ),
                                      icon: const Icon(Icons.check),
                                      color: context.colors.success,
                                      tooltip: l10n.communityModerationApprove,
                                    ),
                                    IconButton(
                                      onPressed: () => _act(
                                        request.requestId,
                                        () => services.communities.denyJoinRequest(
                                            widget.communityId, request.requestId),
                                        l10n.communityModerationDenied,
                                      ),
                                      icon: const Icon(Icons.close),
                                      color: context.colors.danger,
                                      tooltip: l10n.communityModerationDeny,
                                    ),
                                  ],
                                ),
                        ),
                    ],
                  ),
            // Bans
            _bans.isEmpty
                ? EmptyStateView(
                    title: l10n.communityModerationBansEmptyTitle,
                    message: l10n.communityModerationBansEmptyBody,
                    icon: Icons.gavel_outlined,
                  )
                : ListView(
                    children: [
                      for (final ban in _bans)
                        ListTile(
                          leading: const Icon(Icons.gavel_outlined),
                          title: Text(
                            (ban['displayName'] as String?) ??
                                (ban['handle'] as String?) ??
                                l10n.communityModerationBannedAccount,
                            style: const TextStyle(fontSize: 14),
                          ),
                          subtitle: Text(
                            [
                              if (ban['reason'] != null) '${ban['reason']}',
                              if (ban['expiresAt'] != null)
                                l10n.communityModerationBanUntil(
                                    shortDate(DateTime.tryParse('${ban['expiresAt']}')))
                              else
                                l10n.communityModerationBanPermanent,
                            ].join(' · '),
                            style: TextStyle(color: context.colors.textMuted, fontSize: 12),
                          ),
                          trailing: TextButton(
                            onPressed: () {
                              final userId = ban['userId'] as String?;
                              if (userId == null) return;
                              _act(
                                userId,
                                () => services.communities.unban(widget.communityId, userId),
                                l10n.communityModerationUnbanned,
                              );
                            },
                            child: Text(l10n.communityModerationUnban),
                          ),
                        ),
                    ],
                  ),
            // Log
            _log.isEmpty
                ? EmptyStateView(
                    title: l10n.communityModerationLogEmptyTitle,
                    message: l10n.communityModerationLogEmptyBody,
                    icon: Icons.history,
                  )
                : ListView(
                    children: [
                      for (final entry in _log)
                        ListTile(
                          dense: true,
                          leading: Icon(Icons.circle, size: 8, color: context.colors.textSubtle),
                          title: Text(
                            '${entry['action'] ?? l10n.communityModerationLogAction}',
                            style: const TextStyle(fontSize: 13),
                          ),
                          subtitle: Text(
                            [
                              if (entry['actorDisplayName'] != null) '${entry['actorDisplayName']}',
                              relativeTime(DateTime.tryParse('${entry['createdAt']}')),
                              if (entry['reason'] != null) '${entry['reason']}',
                            ].where((part) => part.isNotEmpty).join(' · '),
                            style: TextStyle(color: context.colors.textMuted, fontSize: 11),
                          ),
                        ),
                    ],
                  ),
          ],
        ),
      ),
    );
  }
}
