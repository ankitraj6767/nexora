import 'dart:async';

import 'package:flutter/material.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/post.dart';
import '../../services/services.dart';
import '../../services/session_controller.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../widgets/paged_list.dart';
import 'post_card.dart';

/// The caller's archived posts, most recently archived first: `GET /posts/archived`.
///
/// An archived post is hidden from everybody else and missing from the author's own timeline, so this is the one
/// place it is listed. Each row is the ordinary post card; its menu offers Restore, and a restored (or deleted)
/// post leaves this list — the card's `onRemoved`. Reached from the own profile's menu and from Settings.
class ArchivedPostsScreen extends StatefulWidget {
  const ArchivedPostsScreen({super.key});

  @override
  State<ArchivedPostsScreen> createState() => _ArchivedPostsScreenState();
}

class _ArchivedPostsScreenState extends State<ArchivedPostsScreen> {
  final _listKey = GlobalKey<PagedListViewState<Post>>();
  late final Services _services;
  late final String? _owner;
  late final int _epoch;
  StreamSubscription<void>? _credentials;
  final _retired = ValueNotifier(false);

  String? _currentOwner(Services services) => services.api.hasSession &&
      services.session.status == AuthStatus.signedIn && services.session.isValidated
      ? services.session.profileCacheOwner : null;
  bool get _ownsScope => mounted && !_retired.value && _owner != null &&
      _owner == _currentOwner(_services) && _epoch == _services.api.credentialEpoch;

  void _scopeChanged() {
    if (!mounted || _retired.value || _ownsScope) return;
    setState(() => _retired.value = true);
  }

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _owner = _currentOwner(_services);
    _epoch = _services.api.credentialEpoch;
    _services.session.addListener(_scopeChanged);
    _credentials = _services.api.credentialEpochChanges.listen((_) => _scopeChanged());
    if (!_ownsScope) _scopeChanged();
  }

  @override
  void dispose() {
    _services.session.removeListener(_scopeChanged);
    _credentials?.cancel();
    _retired.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final posts = _services.posts;
    return Scaffold(
      appBar: AppBar(title: Text(l10n.archivedPostsTitle)),
      body: !_ownsScope
        ? Padding(padding: const EdgeInsets.all(Space.x16), child: Text(l10n.deleteAccountScreenSessionChanged))
        : PagedListView<Post>(
        key: _listKey,
        loader: (cursor) async {
          if (!_ownsScope) throw StateError("Retired archive");
          final page = await posts.archived(cursor: cursor as String?);
          if (!_ownsScope || page.items.any((post) => !post.isOwn || !post.isArchived || (post.authorPage == null ? post.authorId != _owner : post.authorId.isNotEmpty || post.authorPage!.pageId.isEmpty))) {
            throw StateError("Unconfirmed own archive");
          }
          return PageResult(page.items, nextCursor: page.nextCursor);
        },
        header: Padding(
          padding: const EdgeInsetsDirectional.fromSTEB(Space.x16, Space.x12, Space.x16, Space.x8),
          child: Text(
            l10n.archivedPostsLead,
            style: TextStyle(color: colors.textMuted, fontSize: 13, height: 1.4),
          ),
        ),
        emptyTitle: l10n.archivedPostsEmptyTitle,
        emptyMessage: l10n.archivedPostsEmptyBody,
        emptyIcon: Icons.archive_outlined,
        itemBuilder: (context, post, index) => PostCard(
          key: ValueKey('archived-${post.id}'),
          post: post,
          privateScopeCurrent: () => _ownsScope,
          privateScopeRetired: _retired,
          onRemoved: () {
            if (_ownsScope) _listKey.currentState?.removeWhere((item) => item.id == post.id);
          },
        ),
      ),
    );
  }
}
