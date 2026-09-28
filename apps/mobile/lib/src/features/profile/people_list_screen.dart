import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/user_summary.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../widgets/avatar.dart';
import '../../widgets/paged_list.dart';

/// Which list of people this screen shows.
enum PeopleListKind { followers, following, friends }

/// Followers, following, or friends for one account.
///
/// One screen for three lists because they differ only in the endpoint and the title. The **server**
/// decides whether the viewer may see the list at all — a refusal surfaces as an ordinary error state
/// rather than being pre-empted here, because the client cannot evaluate somebody else's privacy setting.
///
/// Pages on the graph's keyset: each request after the first sends the last row's `since` as `before` and
/// its `userId` as `beforeId`, and scrolling near the end loads the next page. The lists are bare arrays,
/// so an empty page is the end; a short one is not, because unresolvable accounts are dropped after the
/// fetch.
class PeopleListScreen extends StatefulWidget {
  const PeopleListScreen({super.key, required this.handle, required this.kind});

  /// A handle or a user id, as the route carried it.
  final String handle;
  final PeopleListKind kind;

  @override
  State<PeopleListScreen> createState() => _PeopleListScreenState();
}

class _PeopleListScreenState extends State<PeopleListScreen> {
  static const _pageSize = 30;
  static final _uuid = RegExp(r'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$');

  /// The graph routes take a user id only, so a handle from the route is resolved once, through the
  /// profile read that the gate already applies.
  String? _userId;

  Future<String> _resolveUserId() async {
    final known = _userId;
    if (known != null) return known;
    final key = widget.handle.replaceFirst(RegExp(r'^@'), '');
    if (_uuid.hasMatch(key)) return _userId = key;
    final profile = await NexoraScope.of(context).profiles.byHandle(key);
    return _userId = profile['userId'] as String;
  }

  Future<PageResult<UserSummary>> _load(Object? cursor) async {
    final services = NexoraScope.of(context);
    final userId = await _resolveUserId();
    final after = cursor is GraphCursor ? cursor : null;
    final rows = switch (widget.kind) {
      PeopleListKind.followers => await services.social.followers(userId, after: after, limit: _pageSize),
      PeopleListKind.following => await services.social.following(userId, after: after, limit: _pageSize),
      PeopleListKind.friends => await services.social.friends(userId, after: after, limit: _pageSize),
    };
    // Friends rows carry only an id; followers and following carry a name but no avatar or badge. Either
    // way one batched read fills them in, and an id the viewer may not see keeps what the row had.
    final summaries = rows.isEmpty ? const <String, UserSummary>{} : await services.profiles.summaries(
        rows.map((row) => row.person.userId));
    final people = [for (final row in rows) summaries[row.person.userId] ?? row.person];
    return PageResult(people, nextCursor: rows.isEmpty ? null : rows.last.cursor);
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final title = switch (widget.kind) {
      PeopleListKind.followers => l10n.profileFollowers,
      PeopleListKind.following => l10n.profileFollowing,
      PeopleListKind.friends => l10n.profileFriends,
    };
    return Scaffold(
      appBar: AppBar(title: Text(title)),
      body: PagedListView<UserSummary>(
        loader: _load,
        pageSize: _pageSize,
        emptyTitle: l10n.peopleListEmptyTitle,
        emptyMessage: switch (widget.kind) {
          PeopleListKind.followers => l10n.peopleListNoFollowers,
          PeopleListKind.following => l10n.peopleListNoFollowing,
          PeopleListKind.friends => l10n.peopleListNoFriends,
        },
        emptyIcon: Icons.people_outline,
        itemBuilder: (context, person, index) => PersonTile(person: person),
      ),
    );
  }
}

/// One account in a list, tappable through to their profile.
class PersonTile extends StatelessWidget {
  const PersonTile({super.key, required this.person, this.trailing, this.subtitle});

  final UserSummary person;
  final Widget? trailing;
  final String? subtitle;

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    return ListTile(
      onTap: () => context.push('/u/${person.handle ?? person.userId}'),
      leading: Avatar(label: person.title, seed: person.userId),
      title: Row(
        children: [
          Flexible(
            child: Text(
              person.title,
              overflow: TextOverflow.ellipsis,
              style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 14),
            ),
          ),
          if (person.verified) ...[
            const SizedBox(width: Space.x4),
            Icon(Icons.verified, size: 13, color: colors.accent),
          ],
        ],
      ),
      subtitle: Text(
        subtitle ?? (person.handle != null ? '@${person.handle}' : ''),
        style: TextStyle(color: colors.textMuted, fontSize: 12),
        overflow: TextOverflow.ellipsis,
      ),
      trailing: trailing,
    );
  }
}
