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
class PeopleListScreen extends StatelessWidget {
  const PeopleListScreen({super.key, required this.handle, required this.kind});

  final String handle;
  final PeopleListKind kind;

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final services = NexoraScope.of(context);

    final title = switch (kind) {
      PeopleListKind.followers => l10n.profileFollowers,
      PeopleListKind.following => l10n.profileFollowing,
      PeopleListKind.friends => l10n.profileFriends,
    };

    return Scaffold(
      appBar: AppBar(title: Text(title)),
      body: PagedListView<UserSummary>(
        loader: (cursor) async {
          // The graph endpoints take a user id. A handle works too — the server resolves either — which
          // is what lets a deep link carry the readable form.
          final people = switch (kind) {
            PeopleListKind.followers =>
              await services.social.followers(handle, cursor: cursor as String?),
            PeopleListKind.following =>
              await services.social.following(handle, cursor: cursor as String?),
            PeopleListKind.friends =>
              await services.social.friends(handle, cursor: cursor as String?),
          };
          // These endpoints return bare arrays with no cursor, so a full page is assumed to have more
          // behind it and a short one is treated as the end. Imperfect, and the alternative — stopping at
          // the first short page — would truncate a list the moment one entry was gated out.
          return PageResult(
            people,
            nextCursor: people.length >= 30 ? people.last.userId : null,
          );
        },
        emptyTitle: l10n.peopleListEmptyTitle,
        emptyMessage: switch (kind) {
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
