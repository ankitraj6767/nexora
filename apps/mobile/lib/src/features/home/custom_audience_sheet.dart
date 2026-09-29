import 'package:flutter/material.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/user_summary.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../widgets/avatar.dart';
import '../../widgets/states.dart';

/// One person in a `CUSTOM` audience: the id the server takes (`customAudienceUserIds`) and a name to show.
class AudienceMember {
  const AudienceMember({required this.userId, required this.name, this.handle});

  final String userId;
  final String name;
  final String? handle;

  Map<String, dynamic> toJson() => {'userId': userId, 'name': name, 'handle': ?handle};

  static AudienceMember? tryParse(Object? json) {
    if (json is! Map) return null;
    final id = json['userId'];
    if (id is! String || id.isEmpty) return null;
    final name = json['name'];
    return AudienceMember(
      userId: id,
      name: name is String && name.isNotEmpty ? name : id,
      handle: json['handle'] as String?,
    );
  }
}

/// The largest list the picker loads from each of friends and followers — the web picker's bound. The server
/// caps a custom audience at 500 members, and a picker longer than that is a mailing list.
const _candidateLimit = 200;

/// Picks the people a `CUSTOM` post is shown to, from the author's friends and followers — the same source and
/// fields as the web composer's `CustomAudiencePicker` (`GET /graph/friends/{me}`, `GET /graph/followers/{me}`,
/// friends hydrated through `/users/summaries`). Filtered locally by name or handle: the list is the author's own
/// graph and already on the device, so a server search per keystroke would buy nothing.
///
/// Returns the new selection, or null when dismissed without Done. An empty selection is allowed and said
/// plainly: the server treats it as "only me", not as a mistake to widen.
Future<List<AudienceMember>?> showCustomAudienceSheet(
  BuildContext context, {
  required List<AudienceMember> selected,
}) {
  return showModalBottomSheet<List<AudienceMember>>(
    context: context,
    isScrollControlled: true,
    useSafeArea: true,
    showDragHandle: true,
    builder: (context) => _CustomAudienceSheet(initial: selected),
  );
}

class _CustomAudienceSheet extends StatefulWidget {
  const _CustomAudienceSheet({required this.initial});

  final List<AudienceMember> initial;

  @override
  State<_CustomAudienceSheet> createState() => _CustomAudienceSheetState();
}

class _CustomAudienceSheetState extends State<_CustomAudienceSheet> {
  final _filter = TextEditingController();
  late final Map<String, AudienceMember> _chosen = {
    for (final member in widget.initial) member.userId: member,
  };
  List<AudienceMember>? _people;
  Object? _error;

  @override
  void initState() {
    super.initState();
    _filter.addListener(() => setState(() {}));
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) _load();
    });
  }

  @override
  void dispose() {
    _filter.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    final services = NexoraScope.of(context);
    final me = services.session.me?.userId;
    setState(() {
      _people = null;
      _error = null;
    });
    if (me == null) {
      setState(() => _error = StateError('signed out'));
      return;
    }
    // Each list may fail on its own (either can be unreadable for a moment); only both failing is an error.
    Object? firstError;
    Future<List<GraphMember>?> attempt(Future<List<GraphMember>> read) async {
      try {
        return await read;
      } catch (error) {
        firstError ??= error;
        return null;
      }
    }

    try {
      final followersRead = attempt(services.social.followers(me, limit: _candidateLimit));
      final friendsRead = attempt(services.social.friends(me, limit: _candidateLimit));
      final followers = await followersRead;
      final friends = await friendsRead;
      if (!mounted) return;
      if (followers == null && friends == null) {
        setState(() => _error = firstError);
        return;
      }
      final byId = <String, AudienceMember>{};
      for (final row in followers ?? const <GraphMember>[]) {
        final person = row.person;
        byId[person.userId] = AudienceMember(userId: person.userId, name: person.title, handle: person.handle);
      }
      if (friends != null) {
        // Friend rows carry ids only; the names come from /users/summaries, which omits anybody withheld.
        final missing = friends
            .map((row) => row.person.userId)
            .where((id) => !byId.containsKey(id))
            .toList(growable: false);
        final summaries = await services.profiles.summaries(missing);
        for (final entry in summaries.entries) {
          byId[entry.key] = AudienceMember(
            userId: entry.key,
            name: entry.value.title,
            handle: entry.value.handle,
          );
        }
      }
      if (!mounted) return;
      setState(() {
        _people = byId.values.toList()..sort((a, b) => a.name.toLowerCase().compareTo(b.name.toLowerCase()));
      });
    } catch (error) {
      if (mounted) setState(() => _error = error);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    return Padding(
      padding: EdgeInsets.only(bottom: MediaQuery.viewInsetsOf(context).bottom),
      child: DraggableScrollableSheet(
        expand: false,
        initialChildSize: 0.8,
        minChildSize: 0.4,
        maxChildSize: 0.95,
        builder: (context, scrollController) => Column(
          children: [
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: Space.x16),
              child: Row(
                children: [
                  Expanded(
                    child: Semantics(
                      header: true,
                      child: Text(l10n.customAudienceTitle, style: Theme.of(context).textTheme.titleMedium),
                    ),
                  ),
                  FilledButton(
                    key: const Key('custom-audience-done'),
                    onPressed: () => Navigator.of(context).pop(_chosen.values.toList(growable: false)),
                    style: FilledButton.styleFrom(minimumSize: const Size(72, kTapTarget)),
                    child: Text(l10n.customAudienceDone),
                  ),
                ],
              ),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(Space.x16, Space.x4, Space.x16, Space.x4),
              child: Semantics(
                liveRegion: true,
                child: Text(
                  _chosen.isEmpty ? l10n.customAudienceNoneChosen : l10n.customAudienceChosen(_chosen.length),
                  style: TextStyle(color: colors.textMuted, fontSize: 13),
                ),
              ),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(Space.x16, Space.x4, Space.x16, Space.x8),
              child: TextField(
                key: const Key('custom-audience-filter'),
                controller: _filter,
                decoration: InputDecoration(
                  prefixIcon: const Icon(Icons.search),
                  hintText: l10n.customAudienceFilterHint,
                  isDense: true,
                ),
              ),
            ),
            Expanded(child: _list(context, scrollController)),
          ],
        ),
      ),
    );
  }

  Widget _list(BuildContext context, ScrollController scrollController) {
    final l10n = L10n.of(context);
    final error = _error;
    if (error != null) {
      return ListView(controller: scrollController, children: [ErrorStateView(error: error, onRetry: _load)]);
    }
    final people = _people;
    if (people == null) {
      return Semantics(label: l10n.customAudienceLoading, child: const LoadingState());
    }
    if (people.isEmpty) {
      return ListView(
        controller: scrollController,
        children: [
          EmptyStateView(
            icon: Icons.group_outlined,
            title: l10n.customAudienceEmptyTitle,
            message: l10n.customAudienceEmptyBody,
          ),
        ],
      );
    }
    final needle = _filter.text.trim().toLowerCase().replaceFirst(RegExp(r'^@'), '');
    final shown = needle.isEmpty
        ? people
        : people
            .where((person) =>
                person.name.toLowerCase().contains(needle) ||
                (person.handle?.toLowerCase().contains(needle) ?? false))
            .toList(growable: false);
    if (shown.isEmpty) {
      return ListView(
        controller: scrollController,
        children: [
          Padding(
            padding: const EdgeInsets.all(Space.x24),
            child: Text(l10n.customAudienceNoMatch, textAlign: TextAlign.center),
          ),
        ],
      );
    }
    return ListView.builder(
      controller: scrollController,
      itemCount: shown.length,
      itemBuilder: (context, index) {
        final person = shown[index];
        final chosen = _chosen.containsKey(person.userId);
        return CheckboxListTile(
          key: Key('custom-audience-${person.userId}'),
          value: chosen,
          onChanged: (value) => setState(() {
            if (value == true) {
              _chosen[person.userId] = person;
            } else {
              _chosen.remove(person.userId);
            }
          }),
          secondary: Avatar(label: person.name, seed: person.userId, size: 36),
          title: Text(person.name, overflow: TextOverflow.ellipsis),
          subtitle: person.handle == null ? null : Text('@${person.handle}'),
        );
      },
    );
  }
}
