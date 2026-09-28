import 'package:flutter/material.dart';

import '../../core/api_exception.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../models/post_insights.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/l10n_format.dart';
import '../../widgets/states.dart';

/// Opens [PostInsightsSheet] for [postId]. Offered from the author's own post menu only.
Future<void> showPostInsightsSheet(BuildContext context, String postId) {
  return showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    builder: (context) => PostInsightsSheet(postId: postId),
  );
}

/// One post's numbers for its author: `GET /posts/{id}/insights`.
///
/// The server answers `404 POST_NOT_FOUND` to anybody who is not the author (or a role holder on the page
/// it was published as) — deliberately the same as for a post that does not exist — so a refusal is shown
/// as a notice rather than an error with a retry that could never succeed.
class PostInsightsSheet extends StatefulWidget {
  const PostInsightsSheet({super.key, required this.postId});

  final String postId;

  @override
  State<PostInsightsSheet> createState() => _PostInsightsSheetState();
}

class _PostInsightsSheetState extends State<PostInsightsSheet> {
  PostInsights? _insights;
  Object? _error;
  bool _unavailable = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() {
      _error = null;
      _unavailable = false;
    });
    try {
      final insights = await NexoraScope.of(context).posts.insights(widget.postId);
      if (mounted) setState(() => _insights = insights);
    } on ApiException catch (error) {
      if (!mounted) return;
      setState(() {
        if (error.status == 404 || error.status == 403) {
          _unavailable = true;
        } else {
          _error = error;
        }
      });
    } catch (error) {
      if (mounted) setState(() => _error = error);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final insights = _insights;
    final Widget body;
    if (_unavailable) {
      body = Padding(
        padding: const EdgeInsets.symmetric(vertical: Space.x16),
        child: NoticeBanner(
          key: const Key('post-insights-unavailable'),
          icon: Icons.lock_outline,
          message: l10n.postInsightsUnavailable,
        ),
      );
    } else if (_error != null) {
      body = SizedBox(height: 240, child: ErrorStateView(error: _error!, onRetry: _load));
    } else if (insights == null) {
      body = const SizedBox(height: 240, child: LoadingState());
    } else {
      Widget row(String key, IconData icon, String label, int value, {String? note}) => ListTile(
            key: Key('post-insights-$key'),
            leading: Icon(icon, color: colors.textMuted),
            title: Text(label),
            subtitle: note == null ? null : Text(note, style: TextStyle(color: colors.textMuted, fontSize: 12)),
            trailing: Text(
              countOf(context, value),
              style: Theme.of(context).textTheme.titleMedium,
            ),
          );
      body = Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          row('impressions', Icons.visibility_outlined, l10n.postInsightsImpressions, insights.impressions,
              note: l10n.postInsightsImpressionsNote),
          row('uniqueViewers', Icons.people_outline, l10n.postInsightsUniqueViewers, insights.uniqueViewers,
              note: l10n.postInsightsUniqueViewersNote),
          row('reactions', Icons.emoji_emotions_outlined, l10n.postInsightsReactions, insights.reactions),
          row('comments', Icons.mode_comment_outlined, l10n.postInsightsComments, insights.comments),
          row('reposts', Icons.repeat, l10n.postInsightsReposts, insights.reposts),
          row('quotes', Icons.format_quote_outlined, l10n.postInsightsQuotes, insights.quotes),
          if (insights.asOf != null)
            Padding(
              padding: const EdgeInsets.all(Space.x16),
              child: Text(
                l10n.postInsightsAsOf(dateTimeOf(context, insights.asOf!)),
                key: const Key('post-insights-as-of'),
                style: TextStyle(color: colors.textMuted, fontSize: 12),
              ),
            ),
        ],
      );
    }
    return SafeArea(
      child: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Padding(
              padding: const EdgeInsetsDirectional.fromSTEB(Space.x16, Space.x16, Space.x16, Space.x4),
              child: Semantics(
                header: true,
                child: Text(l10n.postInsightsTitle, style: Theme.of(context).textTheme.titleMedium),
              ),
            ),
            body,
          ],
        ),
      ),
    );
  }
}
