import 'dart:async';

import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../core/api_exception.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../models/community.dart';
import '../../models/profile.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../widgets/paged_list.dart';
import '../../widgets/states.dart';
import '../communities/communities_screen.dart';

/// A profile's Communities tab: `GET /communities/joined-by/{userId}`.
///
/// ## What the list can contain is the server's decision
/// Another person's tab shows public communities, plus restricted ones the viewer is also in; private
/// communities never appear on anybody else's profile. The owner sees all of theirs, with a note saying so.
///
/// ## A withheld tab is not an empty one
/// When the owner's `privacy.profile.communities_visibility` withholds the tab the server answers
/// `403 COMMUNITIES_LIST_PRIVATE`. That renders as "private", never as the empty state — "not in any
/// communities" would be a claim about the person that is not true — and not as an error, because there is
/// nothing to retry.
class ProfileCommunitiesTab extends StatefulWidget {
  const ProfileCommunitiesTab({super.key, required this.profile});

  final Profile profile;

  @override
  State<ProfileCommunitiesTab> createState() => _ProfileCommunitiesTabState();
}

class _ProfileCommunitiesTabState extends State<ProfileCommunitiesTab> {
  bool _withheld = false;
  Object? _blockedRead;
  late final Services _services;
  StreamSubscription<void>? _changes;
  ({String owner, String target, int session, int epoch})? _scope;
  int _revision = 0;

  ({String owner, String target, int session, int epoch})? _readScope() {
    final owner = _services.session.profileCacheOwner;
    if (owner == null || !_services.api.hasSession) return null;
    return (
      owner: owner,
      target: widget.profile.userId,
      session: _services.api.sessionGeneration,
      epoch: _services.api.credentialEpoch,
    );
  }

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _scope = _readScope();
    _services.session.addListener(_syncScope);
    _changes = _services.api.credentialEpochChanges.listen((_) => _syncScope());
  }

  @override
  void didUpdateWidget(covariant ProfileCommunitiesTab oldWidget) {
    super.didUpdateWidget(oldWidget);
    _syncScope();
  }

  void _syncScope() {
    if (!mounted) return;
    final scope = _readScope();
    if (scope == _scope) return;
    setState(() {
      _scope = scope;
      _revision++;
      _withheld = false;
      _blockedRead = null;
    });
  }

  @override
  void dispose() {
    _services.session.removeListener(_syncScope);
    _changes?.cancel();
    super.dispose();
  }

  static bool isWithheld(Object error) =>
      error is ApiException &&
      error.status == 403 &&
      error.code == 'COMMUNITIES_LIST_PRIVATE';

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final scope = _scope, revision = _revision;
    bool current() =>
        mounted &&
        scope != null &&
        scope == _scope &&
        scope == _readScope() &&
        revision == _revision;
    if (scope == null) return const SizedBox.shrink();
    final own = scope.owner == scope.target;
    if (_blockedRead != null) {
      return ListView(
        children: [
          ErrorStateView(
            error: _blockedRead!,
            onRetry: () {
              if (current()) {
                setState(() {
                  _blockedRead = null;
                  _revision++;
                });
              }
            },
          ),
        ],
      );
    }
    final communities = _services.communities;

    if (_withheld) {
      return ListView(
        children: [
          Padding(
            padding: const EdgeInsets.symmetric(vertical: Space.x40),
            child: EmptyStateView(
              title: l10n.profileCommunitiesWithheldTitle,
              message: l10n.profileCommunitiesWithheldBody,
              icon: Icons.lock_outline,
            ),
          ),
        ],
      );
    }

    return PagedListView<Community>(
      key: ValueKey(('profile-communities', scope, revision)),
      loader: (cursor) async {
        if (!current()) throw const FormatException('Retired community view');
        try {
          final page = await communities.joinedBy(
            scope.target,
            cursor: cursor as String?,
          );
          if (!current()) throw const FormatException('Retired community view');
          return PageResult(page.items, nextCursor: page.nextCursor);
        } catch (error) {
          if (current() &&
              error is ApiException &&
              (error.status == 403 || error.status == 404)) {
            setState(() {
              _withheld = isWithheld(error);
              if (!_withheld) _blockedRead = error;
              _revision++;
            });
          }
          rethrow;
        }
      },
      header: own
          ? Padding(
              padding: const EdgeInsetsDirectional.fromSTEB(
                Space.x16,
                Space.x12,
                Space.x16,
                Space.x4,
              ),
              child: Row(
                children: [
                  Expanded(
                    child: Text(
                      l10n.profileCommunitiesOwnNote,
                      style: TextStyle(
                        color: colors.textSubtle,
                        fontSize: 12,
                        height: 1.4,
                      ),
                    ),
                  ),
                  TextButton(
                    onPressed: () {
                      if (current()) context.push('/settings/privacy');
                    },
                    style: TextButton.styleFrom(
                      minimumSize: const Size(kTapTarget, kTapTarget),
                    ),
                    child: Text(l10n.settingsPrivacy),
                  ),
                ],
              ),
            )
          : null,
      emptyTitle: l10n.profileCommunitiesEmptyTitle,
      emptyMessage: own
          ? l10n.profileCommunitiesEmptyOwn
          : l10n.profileCommunitiesEmptyOther,
      emptyIcon: Icons.groups_outlined,
      emptyContinuationLabel: l10n.ownListLoadMore,
      restartPageOnError: (error) =>
          error is ApiException &&
          error.status == 400 &&
          error.code == 'INVALID_CURSOR',
      restartPageLabel: l10n.actionRetry,
      itemBuilder: (context, community, index) =>
          CommunityTile(community: community, scopeCurrent: current),
    );
  }
}
