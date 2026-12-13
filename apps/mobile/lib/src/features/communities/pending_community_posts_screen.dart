import 'package:flutter/material.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../services/post_service.dart';
import '../../services/services.dart';
import '../../services/session_controller.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/l10n_format.dart';

/// The signed-in writer's own posts still awaiting approval. No moderation, share, or removal actions.
class PendingCommunityPostsScreen extends StatefulWidget {
  const PendingCommunityPostsScreen({super.key});

  @override
  State<PendingCommunityPostsScreen> createState() =>
      _PendingCommunityPostsScreenState();
}

class _PendingCommunityPostsScreenState
    extends State<PendingCommunityPostsScreen> {
  ({String owner, int epoch})? _scope;
  List<PendingCommunityPost>? _rows;
  bool _loading = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  ({String owner, int epoch})? _validatedScope(Services services) {
    final owner = services.session.me?.userId;
    if (services.session.status != AuthStatus.signedIn ||
        !services.session.isValidated ||
        !services.api.hasSession ||
        owner == null) {
      return null;
    }
    return (owner: owner, epoch: services.api.credentialEpoch);
  }

  Future<void> _load() async {
    if (_loading) return;
    final services = NexoraScope.of(context);
    final scope = _validatedScope(services);
    if (scope == null) return;
    setState(() {
      _scope = scope;
      _rows = null;
      _loading = true;
    });
    final rows = await services.posts.readOwnPendingCommunityPosts(scope.owner);
    if (!mounted) return;
    final sameScope =
        identical(services, NexoraScope.of(context)) &&
        _validatedScope(services) == scope;
    setState(() {
      _loading = false;
      _rows = sameScope ? rows : null;
      _scope = sameScope ? scope : null;
    });
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final services = NexoraScope.of(context);
    return Scaffold(
      appBar: AppBar(title: Text(l10n.communityOwnPendingTitle)),
      body: AnimatedBuilder(
        animation: services.session,
        builder: (context, _) {
          final scope = _validatedScope(services);
          final isCurrent = scope != null && _scope == scope;
          final rows = isCurrent ? _rows : null;
          final colors = context.colors;
          return ListView(
            padding: const EdgeInsets.all(Space.x16),
            children: [
              Text(l10n.communityOwnPendingLead),
              Align(
                alignment: AlignmentDirectional.centerStart,
                child: TextButton.icon(
                  onPressed: _loading || scope == null ? null : _load,
                  icon: const Icon(Icons.refresh),
                  label: Text(l10n.communityOwnPendingRefresh),
                ),
              ),
              if (_loading && isCurrent)
                const Center(child: CircularProgressIndicator())
              else if (rows == null)
                Semantics(
                  liveRegion: true,
                  child: Text(l10n.communityOwnPendingUnavailable),
                )
              else if (rows.isEmpty)
                Text(l10n.communityOwnPendingEmpty)
              else
                for (final post in rows)
                  Card(
                    key: ValueKey(post.id),
                    child: Padding(
                      padding: const EdgeInsets.all(Space.x12),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            dateTimeOf(context, post.createdAt),
                            style: TextStyle(
                              color: colors.textMuted,
                              fontSize: 12,
                            ),
                          ),
                          const SizedBox(height: Space.x4),
                          Text(
                            post.body?.trim().isNotEmpty == true
                                ? post.body!
                                : l10n.communityOwnPendingNoText,
                            maxLines: 3,
                            overflow: TextOverflow.ellipsis,
                          ),
                          const SizedBox(height: Space.x4),
                          Text(
                            post.reviewUnavailable
                                ? l10n.communityOwnPendingNoReviewer
                                : l10n.communityOwnPendingAwaiting,
                            style: TextStyle(
                              color: colors.warning,
                              fontSize: 12,
                            ),
                          ),
                        ],
                      ),
                    ),
                  ),
            ],
          );
        },
      ),
    );
  }
}
