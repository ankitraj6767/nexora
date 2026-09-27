import 'package:flutter/material.dart';

import '../core/api_exception.dart';
import '../l10n/generated/app_localizations.dart';
import '../theme/theme.dart';
import '../theme/tokens.dart';

/// The states every data screen must handle (brief §44): loading, skeleton, empty, error, offline,
/// retry and end-of-list. Centralised so they look identical everywhere and so a new screen cannot
/// accidentally ship only the happy path.

/// A centred progress indicator for a first load where a skeleton would be misleading — a detail
/// screen, say, whose shape is not known until the data arrives.
class LoadingState extends StatelessWidget {
  const LoadingState({super.key});

  @override
  Widget build(BuildContext context) {
    return const Center(
      child: Padding(
        padding: EdgeInsets.all(Space.x32),
        child: CircularProgressIndicator(),
      ),
    );
  }
}

/// An empty state: a title, a sentence, and an optional action.
class EmptyStateView extends StatelessWidget {
  const EmptyStateView({
    super.key,
    required this.title,
    required this.message,
    this.icon = Icons.inbox_outlined,
    this.action,
  });

  final String title;
  final String message;
  final IconData icon;
  final Widget? action;

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(Space.x32),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(icon, size: 40, color: colors.textSubtle),
            const SizedBox(height: Space.x16),
            Text(title, style: Theme.of(context).textTheme.titleMedium, textAlign: TextAlign.center),
            const SizedBox(height: Space.x8),
            Text(
              message,
              textAlign: TextAlign.center,
              style: TextStyle(color: colors.textMuted),
            ),
            if (action != null) ...[const SizedBox(height: Space.x16), action!],
          ],
        ),
      ),
    );
  }
}

/// An error state with a retry affordance. Shows the server's own message when it is an [ApiException],
/// which is written for the user; anything else gets a generic line rather than a stack trace.
class ErrorStateView extends StatelessWidget {
  const ErrorStateView({super.key, required this.error, this.onRetry});

  final Object error;
  final VoidCallback? onRetry;

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    final l10n = L10n.of(context);
    final message = error is ApiException
        ? (error as ApiException).message
        : l10n.stateErrorGeneric;
    final isNetwork = error is ApiException && (error as ApiException).isNetwork;

    return Center(
      child: Padding(
        padding: const EdgeInsets.all(Space.x32),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(
              isNetwork ? Icons.wifi_off_outlined : Icons.error_outline,
              size: 40,
              color: colors.danger,
            ),
            const SizedBox(height: Space.x16),
            Text(
              isNetwork ? l10n.stateOfflineTitle : l10n.stateErrorTitle,
              style: Theme.of(context).textTheme.titleMedium,
            ),
            const SizedBox(height: Space.x8),
            Text(message, textAlign: TextAlign.center, style: TextStyle(color: colors.textMuted)),
            if (onRetry != null) ...[
              const SizedBox(height: Space.x16),
              OutlinedButton(onPressed: onRetry, child: Text(l10n.actionRetry)),
            ],
          ],
        ),
      ),
    );
  }
}

/// A shimmer-free skeleton block, for placeholder rows during load where a spinner would be too coarse.
///
/// Deliberately static. A shimmer is a continuous animation on the largest surface of the screen, which
/// is exactly what somebody who set "reduce motion" asked not to see, and gating it on that setting
/// means maintaining two loading states. A calm block is honest and costs nothing.
class SkeletonBox extends StatelessWidget {
  const SkeletonBox({super.key, this.width, this.height = 12, this.radius = Radii.sm});

  final double? width;
  final double height;
  final double radius;

  @override
  Widget build(BuildContext context) {
    return Container(
      width: width,
      height: height,
      decoration: BoxDecoration(
        color: context.colors.surfaceSunken,
        borderRadius: BorderRadius.circular(radius),
      ),
    );
  }
}

/// A feed-shaped skeleton: what a post card's layout looks like before it has content.
///
/// Used instead of a spinner on first load of any list, because it preserves the scroll extent and stops
/// the screen jumping when real rows replace it.
class SkeletonFeed extends StatelessWidget {
  const SkeletonFeed({super.key, this.rows = 4});

  final int rows;

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    return ListView.builder(
      // Excluded from semantics entirely: a screen reader announcing six identical placeholder blocks
      // is worse than silence while loading.
      itemCount: rows,
      physics: const NeverScrollableScrollPhysics(),
      itemBuilder: (context, index) => ExcludeSemantics(
        child: Container(
          decoration: BoxDecoration(
            border: Border(bottom: BorderSide(color: colors.border)),
          ),
          padding: const EdgeInsets.all(Space.x16),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  const SkeletonBox(width: 40, height: 40, radius: Radii.full),
                  const SizedBox(width: Space.x12),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: const [
                        SkeletonBox(width: 140, height: 12),
                        SizedBox(height: Space.x6),
                        SkeletonBox(width: 90, height: 10),
                      ],
                    ),
                  ),
                ],
              ),
              const SizedBox(height: Space.x16),
              const SkeletonBox(height: 12),
              const SizedBox(height: Space.x8),
              const SkeletonBox(width: 220, height: 12),
            ],
          ),
        ),
      ),
    );
  }
}

/// A slim banner for a degraded but usable state — offline with cached content, a reconnecting socket, a
/// search backend answering partially.
///
/// Distinct from [ErrorStateView] on purpose: that one replaces the content because there is none, this
/// one sits above content that is real but possibly stale. Conflating the two either hides working data
/// or claims freshness the app cannot vouch for.
class NoticeBanner extends StatelessWidget {
  const NoticeBanner({
    super.key,
    required this.message,
    this.icon = Icons.cloud_off_outlined,
    this.onAction,
    this.actionLabel,
    this.tone = NoticeTone.neutral,
  });

  final String message;
  final IconData icon;
  final VoidCallback? onAction;
  final String? actionLabel;
  final NoticeTone tone;

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    final (background, foreground) = switch (tone) {
      NoticeTone.neutral => (colors.surfaceSunken, colors.textMuted),
      NoticeTone.warning => (colors.warningSubtle, colors.warning),
      NoticeTone.danger => (colors.dangerSubtle, colors.danger),
    };

    return Semantics(
      liveRegion: true,
      child: Container(
        width: double.infinity,
        color: background,
        padding: const EdgeInsets.symmetric(horizontal: Space.x16, vertical: Space.x8),
        child: Row(
          children: [
            Icon(icon, size: 16, color: foreground),
            const SizedBox(width: Space.x8),
            Expanded(
              child: Text(message, style: TextStyle(color: foreground, fontSize: 13)),
            ),
            if (onAction != null && actionLabel != null)
              TextButton(
                onPressed: onAction,
                style: TextButton.styleFrom(
                  minimumSize: const Size(0, kTapTarget),
                  padding: const EdgeInsets.symmetric(horizontal: Space.x8),
                ),
                child: Text(actionLabel!, style: TextStyle(color: foreground, fontSize: 13)),
              ),
          ],
        ),
      ),
    );
  }
}

enum NoticeTone { neutral, warning, danger }

/// The footer of a paginated list: a spinner while the next page loads, a retry row when it failed, and
/// nothing at all once the list has ended.
///
/// The retry row is the part usually missing. A pagination failure that silently stops looks identical
/// to the end of the list, so the user concludes there is nothing more rather than that something broke.
class PaginationFooter extends StatelessWidget {
  const PaginationFooter({
    super.key,
    required this.isLoading,
    this.error,
    this.onRetry,
    this.hasMore = true,
    this.endLabel,
  });

  final bool isLoading;
  final Object? error;
  final VoidCallback? onRetry;
  final bool hasMore;
  final String? endLabel;

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;

    if (isLoading) {
      return const Padding(
        padding: EdgeInsets.symmetric(vertical: Space.x24),
        child: Center(child: SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2))),
      );
    }

    if (error != null) {
      return Padding(
        padding: const EdgeInsets.symmetric(vertical: Space.x16, horizontal: Space.x16),
        child: Center(
          child: TextButton.icon(
            onPressed: onRetry,
            icon: Icon(Icons.refresh, size: 18, color: colors.accentText),
            label: Text(L10n.of(context).stateLoadMoreFailed),
          ),
        ),
      );
    }

    if (!hasMore && endLabel != null) {
      return Padding(
        padding: const EdgeInsets.symmetric(vertical: Space.x24, horizontal: Space.x16),
        child: Center(
          child: Text(endLabel!, style: TextStyle(color: colors.textSubtle, fontSize: 13)),
        ),
      );
    }

    return const SizedBox(height: Space.x24);
  }
}

/// A small inline pill, for labels like "Under review" or a role badge.
class Pill extends StatelessWidget {
  const Pill({super.key, required this.label, this.color, this.background, this.icon});

  final String label;
  final Color? color;
  final Color? background;
  final IconData? icon;

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    final foreground = color ?? colors.textMuted;
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: Space.x8, vertical: Space.x2),
      decoration: BoxDecoration(
        color: background ?? colors.surfaceSunken,
        borderRadius: BorderRadius.circular(Radii.sm),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          if (icon != null) ...[
            Icon(icon, size: 11, color: foreground),
            const SizedBox(width: Space.x4),
          ],
          Text(
            label,
            style: TextStyle(color: foreground, fontSize: 11, fontWeight: FontWeight.w500),
          ),
        ],
      ),
    );
  }
}

/// A titled group of rows, as used throughout Settings.
class SettingsSection extends StatelessWidget {
  const SettingsSection({super.key, this.title, required this.children, this.footnote});

  final String? title;
  final List<Widget> children;
  final String? footnote;

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        if (title != null)
          Padding(
            padding: const EdgeInsetsDirectional.fromSTEB(Space.x16, Space.x24, Space.x16, Space.x8),
            child: Text(
              title!.toUpperCase(),
              style: TextStyle(
                color: colors.textSubtle,
                fontSize: 11,
                fontWeight: FontWeight.w600,
                letterSpacing: 0.6,
              ),
            ),
          ),
        Container(
          decoration: BoxDecoration(
            color: colors.surface,
            border: Border(
              top: BorderSide(color: colors.border),
              bottom: BorderSide(color: colors.border),
            ),
          ),
          child: Column(children: children),
        ),
        if (footnote != null)
          Padding(
            padding: const EdgeInsetsDirectional.fromSTEB(Space.x16, Space.x8, Space.x16, 0),
            child: Text(
              footnote!,
              style: TextStyle(color: colors.textSubtle, fontSize: 12, height: 1.4),
            ),
          ),
      ],
    );
  }
}

/// Confirms a destructive action.
///
/// Returns true only on explicit confirmation. Used for every irreversible operation — blocking,
/// declining a message request, deleting a post, leaving a community you own — because each of those is
/// one tap away from something the user cannot undo.
Future<bool> confirmDestructive(
  BuildContext context, {
  required String title,
  required String message,
  String? confirmLabel,
  String? cancelLabel,
}) async {
  final colors = context.colors;
  final l10n = L10n.of(context);
  final result = await showDialog<bool>(
    context: context,
    builder: (context) => AlertDialog(
      title: Text(title),
      content: Text(message),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(context).pop(false),
          child: Text(cancelLabel ?? l10n.actionCancel),
        ),
        TextButton(
          onPressed: () => Navigator.of(context).pop(true),
          style: TextButton.styleFrom(foregroundColor: colors.danger),
          child: Text(confirmLabel ?? l10n.actionConfirm),
        ),
      ],
    ),
  );
  return result ?? false;
}

/// Shows a message in a snackbar, guarding against a disposed context.
void showMessage(BuildContext context, String message, {bool isError = false}) {
  if (!context.mounted) return;
  final colors = context.colors;
  ScaffoldMessenger.of(context).showSnackBar(
    SnackBar(
      content: Text(message),
      backgroundColor: isError ? colors.danger : null,
      behavior: SnackBarBehavior.floating,
    ),
  );
}

/// Turns any thrown object into a line worth showing a user.
///
/// The server writes its own error copy for exactly this purpose, so an [ApiException] is passed through
/// verbatim. Anything else gets a generic sentence — never a `toString()`, which leaks internals into
/// the interface and tells the user nothing they can act on.
String describeError(Object error) {
  if (error is ApiException) return error.message;
  return 'Something went wrong. Please try again.';
}
