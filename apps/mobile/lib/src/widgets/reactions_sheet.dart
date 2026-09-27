import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../l10n/generated/app_localizations.dart';
import '../models/comment.dart';
import '../models/user_summary.dart';
import '../services/services.dart';
import '../theme/theme.dart';
import '../theme/tokens.dart';
import 'avatar.dart';
import 'reaction_bar.dart';
import 'states.dart';

/// "Who reacted", tabbed by reaction type: `GET /reactions/{type}/{id}` for the per-type counts, then
/// `GET /reactions/{type}/{id}/actors?type=` per tab, hydrated through `GET /users/summaries`.
///
/// The actors endpoint answers ids only, and the summaries endpoint silently withholds anybody the viewer
/// may not see. So a tab can resolve fewer people than it has ids, and the sheet says how many were not
/// shown rather than presenting a shorter list as the whole answer.
Future<void> showReactionsSheet(
  BuildContext context, {
  required String targetType,
  required String targetId,
}) {
  return showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    builder: (context) => FractionallySizedBox(
      heightFactor: 0.7,
      child: ReactionsSheet(targetType: targetType, targetId: targetId),
    ),
  );
}

class ReactionsSheet extends StatefulWidget {
  const ReactionsSheet({super.key, required this.targetType, required this.targetId});

  final String targetType;
  final String targetId;

  @override
  State<ReactionsSheet> createState() => _ReactionsSheetState();
}

class _ReactionsSheetState extends State<ReactionsSheet> {
  ReactionSummary? _summary;
  Object? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() => _error = null);
    try {
      final summary = await NexoraScope.of(context)
          .reactions
          .summary(targetType: widget.targetType, targetId: widget.targetId);
      if (mounted) setState(() => _summary = summary);
    } catch (error) {
      if (mounted) setState(() => _error = error);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final summary = _summary;
    if (_error != null) return ErrorStateView(error: _error!, onRetry: _load);
    if (summary == null) return const LoadingState();

    // Only types somebody actually used get a tab; six empty tabs would be six dead ends.
    final types = summary.byType.entries.where((entry) => entry.value > 0).toList()
      ..sort((a, b) => b.value.compareTo(a.value));
    if (types.isEmpty) {
      return EmptyStateView(
        icon: Icons.emoji_emotions_outlined,
        title: l10n.reactionsEmpty,
        message: l10n.reactionsEmptyBody,
      );
    }

    return DefaultTabController(
      length: types.length + 1,
      child: Column(
        children: [
          Padding(
            padding: const EdgeInsetsDirectional.fromSTEB(Space.x16, Space.x16, Space.x16, 0),
            child: Semantics(
              header: true,
              child: Text(l10n.reactionsSheetTitle, style: Theme.of(context).textTheme.titleMedium),
            ),
          ),
          TabBar(
            isScrollable: true,
            tabAlignment: TabAlignment.start,
            tabs: [
              Tab(text: l10n.reactionsTab(l10n.reactionsAll, summary.total)),
              for (final entry in types)
                Tab(
                  icon: Icon(ReactionVisuals.icon(entry.key),
                      size: 18, color: ReactionVisuals.colour(context, entry.key)),
                  text: l10n.reactionsTab(ReactionVisuals.label(l10n, entry.key), entry.value),
                ),
            ],
          ),
          Expanded(
            child: TabBarView(
              children: [
                _ActorList(targetType: widget.targetType, targetId: widget.targetId),
                for (final entry in types)
                  _ActorList(
                    targetType: widget.targetType,
                    targetId: widget.targetId,
                    type: entry.key,
                  ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _ActorList extends StatefulWidget {
  const _ActorList({required this.targetType, required this.targetId, this.type});

  final String targetType;
  final String targetId;
  final String? type;

  @override
  State<_ActorList> createState() => _ActorListState();
}

class _ActorListState extends State<_ActorList> with AutomaticKeepAliveClientMixin {
  List<UserSummary>? _people;
  int _withheld = 0;
  Object? _error;

  @override
  bool get wantKeepAlive => true;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() => _error = null);
    final services = NexoraScope.of(context);
    try {
      final ids = await services.reactions
          .actorIds(targetType: widget.targetType, targetId: widget.targetId, type: widget.type);
      final resolved = await services.profiles.summaries(ids);
      if (!mounted) return;
      setState(() {
        // In the server's order, which is its own (newest first), not the map's.
        _people = [for (final id in ids) ?resolved[id]];
        _withheld = ids.length - _people!.length;
      });
    } catch (error) {
      if (mounted) setState(() => _error = error);
    }
  }

  @override
  Widget build(BuildContext context) {
    super.build(context);
    final l10n = L10n.of(context);
    final people = _people;
    if (_error != null) return ErrorStateView(error: _error!, onRetry: _load);
    if (people == null) return const LoadingState();
    return ListView(
      children: [
        for (final person in people)
          ListTile(
            minTileHeight: 56,
            leading: Avatar(label: person.title, seed: person.userId),
            title: Text(person.title),
            subtitle: person.handle == null ? null : Text('@${person.handle}'),
            onTap: () {
              Navigator.of(context).pop();
              context.push('/u/${person.handle ?? person.userId}');
            },
          ),
        if (_withheld > 0)
          Padding(
            padding: const EdgeInsets.all(Space.x16),
            child: Text(
              l10n.reactionsWithheld(_withheld),
              style: TextStyle(color: context.colors.textMuted, fontSize: 12),
            ),
          ),
      ],
    );
  }
}
