import 'dart:async';

import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../core/api_exception.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../services/services.dart';
import '../../widgets/paged_list.dart';

typedef _TagListScope = ({String owner, int session, int epoch});

/// The existing own followed-tag directory. Tag changes remain on the tag page.
class FollowedHashtagsScreen extends StatefulWidget {
  const FollowedHashtagsScreen({super.key});

  @override
  State<FollowedHashtagsScreen> createState() => _FollowedHashtagsScreenState();
}

class _FollowedHashtagsScreenState extends State<FollowedHashtagsScreen> {
  late final Services _services;
  StreamSubscription<void>? _changes;
  _TagListScope? _scope;
  var _list = GlobalKey<PagedListViewState<String>>();

  _TagListScope? _readScope() {
    final owner = _services.session.profileCacheOwner;
    if (owner == null || !_services.api.hasSession) return null;
    return (
      owner: owner,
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

  void _syncScope() {
    if (!mounted) return;
    final scope = _readScope();
    if (scope == _scope) return;
    setState(() {
      _scope = scope;
      _list = GlobalKey<PagedListViewState<String>>();
    });
  }

  @override
  void dispose() {
    _services.session.removeListener(_syncScope);
    _changes?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final l = L10n.of(context);
    final scope = _scope, list = _list;
    bool current() =>
        mounted &&
        scope != null &&
        scope == _scope &&
        scope == _readScope() &&
        list == _list;
    return Scaffold(
      appBar: AppBar(title: Text(l.followedHashtagsTitle)),
      body: !current()
          ? Center(child: Text(l.followedHashtagsUnavailable))
          : PagedListView<String>(
              key: list,
              pageSize: 50,
              loader: (cursor) async {
                if (!current()) {
                  throw const FormatException('Retired followed tags');
                }
                final page = await _services.posts.followedHashtags(
                  cursor: cursor as String?,
                );
                if (!current()) {
                  throw const FormatException('Retired followed tags');
                }
                return PageResult(page.items, nextCursor: page.nextCursor);
              },
              emptyTitle: l.followedHashtagsEmptyTitle,
              emptyMessage: l.followedHashtagsEmptyBody,
              emptyIcon: Icons.tag,
              emptyContinuationLabel: l.ownListLoadMore,
              restartPageOnError: (error) =>
                  error is ApiException &&
                  error.status == 400 &&
                  error.code == 'INVALID_CURSOR',
              restartPageLabel: l.actionRetry,
              itemBuilder: (context, tag, index) => ListTile(
                leading: const Icon(Icons.tag),
                title: Text('#$tag'),
                trailing: const Icon(Icons.chevron_right),
                onTap: () async {
                  if (!current()) return;
                  await context.push('/tags/${Uri.encodeComponent(tag)}');
                  if (current()) await list.currentState?.refresh();
                },
              ),
            ),
    );
  }
}
