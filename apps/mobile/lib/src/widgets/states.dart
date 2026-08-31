import 'package:flutter/material.dart';

import '../core/api_exception.dart';
import '../theme/theme.dart';
import '../theme/tokens.dart';

/// The four states every data screen must handle (brief §44): loading, empty, error, and — through
/// the widgets that use these — the loaded content itself. Centralised so they look identical
/// everywhere.

/// A centred progress indicator for a first load.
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
            Text(title, style: Theme.of(context).textTheme.titleMedium),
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
    final message = error is ApiException
        ? (error as ApiException).message
        : 'Something went wrong. Please try again.';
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
              isNetwork ? 'You appear to be offline' : 'Couldn\u2019t load this',
              style: Theme.of(context).textTheme.titleMedium,
            ),
            const SizedBox(height: Space.x8),
            Text(message, textAlign: TextAlign.center, style: TextStyle(color: colors.textMuted)),
            if (onRetry != null) ...[
              const SizedBox(height: Space.x16),
              OutlinedButton(onPressed: onRetry, child: const Text('Try again')),
            ],
          ],
        ),
      ),
    );
  }
}

/// A shimmer-free skeleton block, for placeholder rows during load where a spinner would be too coarse.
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
