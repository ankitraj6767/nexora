import 'package:flutter/material.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/page_profile.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/format.dart';
import '../../widgets/states.dart';

/// Page insights.
///
/// **Absent metrics are shown as absent, never as zero.** The server names what it does not compute — there
/// is no unfollow count, no per-post performance and no audience demographics — and a zero in their place
/// would be a claim the server never made. That distinction matters most in analytics, where a wrong number
/// is acted on.
class PageInsightsScreen extends StatefulWidget {
  const PageInsightsScreen({super.key, required this.pageId});

  final String pageId;

  @override
  State<PageInsightsScreen> createState() => _PageInsightsScreenState();
}

class _PageInsightsScreenState extends State<PageInsightsScreen> {
  PageInsights? _insights;
  Object? _error;
  bool _loading = true;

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
    try {
      final insights = await NexoraScope.of(context).pages.insights(widget.pageId);
      if (!mounted) return;
      setState(() {
        _insights = insights;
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

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final insights = _insights;

    return Scaffold(
      appBar: AppBar(title: Text(l10n.pagesInsights)),
      body: _loading
          ? const LoadingState()
          : _error != null
              ? ErrorStateView(error: _error!, onRetry: _load)
              : insights == null
                  ? EmptyStateView(
                      title: l10n.pageInsightsEmptyTitle,
                      message: l10n.pageInsightsEmptyBody,
                      icon: Icons.insights_outlined,
                    )
                  : RefreshIndicator(
                      onRefresh: _load,
                      child: ListView(
                        padding: const EdgeInsets.all(Space.x16),
                        children: [
                          Row(
                            children: [
                              _MetricCard(
                                label: l10n.profileFollowers,
                                value: compactCount(insights.followerCount),
                              ),
                              const SizedBox(width: Space.x8),
                              _MetricCard(
                                label: l10n.profilePosts,
                                value: compactCount(insights.postCount),
                              ),
                            ],
                          ),
                          if (insights.reachEstimate != null) ...[
                            const SizedBox(height: Space.x8),
                            _MetricCard(
                              label: l10n.pageInsightsReach,
                              value: compactCount(insights.reachEstimate),
                              wide: true,
                            ),
                          ],
                          if (insights.followerGrowth.isNotEmpty) ...[
                            const SizedBox(height: Space.x24),
                            Text(
                              l10n.pageInsightsGrowthTitle,
                              style: TextStyle(
                                color: colors.textSubtle,
                                fontSize: 11,
                                fontWeight: FontWeight.w600,
                                letterSpacing: 0.6,
                              ),
                            ),
                            const SizedBox(height: Space.x12),
                            _GrowthChart(points: insights.followerGrowth),
                          ],
                          if (insights.omissions.isNotEmpty) ...[
                            const SizedBox(height: Space.x24),
                            Container(
                              padding: const EdgeInsets.all(Space.x12),
                              decoration: BoxDecoration(
                                color: colors.surfaceSunken,
                                borderRadius: BorderRadius.circular(Radii.md),
                              ),
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Row(
                                    children: [
                                      Icon(Icons.info_outline, size: 16, color: colors.textMuted),
                                      const SizedBox(width: Space.x8),
                                      Text(
                                        l10n.pagesNotComputed,
                                        style: TextStyle(
                                          color: colors.textMuted,
                                          fontSize: 12,
                                          fontWeight: FontWeight.w600,
                                        ),
                                      ),
                                    ],
                                  ),
                                  const SizedBox(height: Space.x8),
                                  for (final omission in insights.omissions)
                                    Padding(
                                      padding: const EdgeInsets.only(bottom: 2),
                                      child: Text(
                                        '• ${_omissionLabel(l10n, omission)}',
                                        style: TextStyle(
                                          color: colors.textMuted,
                                          fontSize: 12,
                                          height: 1.4,
                                        ),
                                      ),
                                    ),
                                ],
                              ),
                            ),
                          ],
                          if (insights.computedAt != null) ...[
                            const SizedBox(height: Space.x16),
                            Text(
                              l10n.pageInsightsLastUpdated(relativeTime(insights.computedAt)),
                              style: TextStyle(color: colors.textSubtle, fontSize: 12),
                            ),
                          ],
                          const SizedBox(height: Space.x32),
                        ],
                      ),
                    ),
    );
  }

  static String _omissionLabel(L10n l10n, String omission) => switch (omission) {
        'UNFOLLOW_COUNT' => l10n.pageInsightsOmissionUnfollows,
        'POST_PERFORMANCE' => l10n.pageInsightsOmissionPostPerformance,
        'AUDIENCE_DEMOGRAPHICS' => l10n.pageInsightsOmissionDemographics,
        _ => omission
            .split('_')
            .map((word) => word.isEmpty
                ? word
                : '${word[0]}${word.substring(1).toLowerCase()}')
            .join(' '),
      };
}

class _MetricCard extends StatelessWidget {
  const _MetricCard({required this.label, required this.value, this.wide = false});

  final String label;
  final String value;
  final bool wide;

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    final card = Container(
      padding: const EdgeInsets.all(Space.x16),
      decoration: BoxDecoration(
        border: Border.all(color: colors.border),
        borderRadius: BorderRadius.circular(Radii.lg),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(value, style: const TextStyle(fontSize: 22, fontWeight: FontWeight.w700)),
          const SizedBox(height: 2),
          Text(label, style: TextStyle(color: colors.textMuted, fontSize: 12)),
        ],
      ),
    );
    return wide ? SizedBox(width: double.infinity, child: card) : Expanded(child: card);
  }
}

/// A bare bar chart.
///
/// Hand-drawn rather than pulling in a charting dependency: this is one series of small integers, and a
/// charting library would be a large dependency for a single bar row. Values are announced to a screen
/// reader, because a chart nobody can read is decoration.
class _GrowthChart extends StatelessWidget {
  const _GrowthChart({required this.points});

  final List<InsightPoint> points;

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final visible = points.length > 30 ? points.sublist(points.length - 30) : points;
    final max = visible.fold<int>(1, (best, point) => point.value > best ? point.value : best);

    return Semantics(
      label: l10n.pageInsightsGrowthSemantics(visible.length, max),
      child: SizedBox(
        height: 96,
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.end,
          children: [
            for (final point in visible)
              Expanded(
                child: Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 1),
                  child: Column(
                    mainAxisAlignment: MainAxisAlignment.end,
                    children: [
                      Container(
                        // A floor of 2px so a zero-day is still visible as a day rather than as a gap.
                        height: (point.value / max * 80).clamp(2, 80),
                        decoration: BoxDecoration(
                          color: point.value == 0 ? colors.border : colors.accent,
                          borderRadius: BorderRadius.circular(2),
                        ),
                      ),
                    ],
                  ),
                ),
              ),
          ],
        ),
      ),
    );
  }
}
