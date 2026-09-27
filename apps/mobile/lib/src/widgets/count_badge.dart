import 'package:flutter/material.dart';

import '../l10n/generated/app_localizations.dart';
import '../theme/theme.dart';

/// An unread count over an icon.
///
/// Caps at 99+ rather than rendering a four-digit number that overflows the dot, and announces the count
/// to a screen reader — a visual-only badge is invisible to exactly the people who most need to know
/// there is something waiting. Positioned with `end` rather than `right`, so in a right-to-left layout
/// the dot sits on the leading corner of the icon the way the reader's eye expects.
class CountBadge extends StatelessWidget {
  const CountBadge({super.key, required this.count, required this.child});

  final int count;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    if (count <= 0) return child;
    final colors = context.colors;
    final label = count > 99 ? '99+' : '$count';

    return Semantics(
      label: L10n.of(context).badgeUnread(label),
      child: Stack(
        clipBehavior: Clip.none,
        children: [
          child,
          PositionedDirectional(
            end: -6,
            top: -4,
            child: ExcludeSemantics(
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 1),
                constraints: const BoxConstraints(minWidth: 16),
                decoration: BoxDecoration(
                  color: colors.danger,
                  borderRadius: BorderRadius.circular(999),
                  border: Border.all(color: colors.surface, width: 1.5),
                ),
                child: Text(
                  label,
                  textAlign: TextAlign.center,
                  style: const TextStyle(
                    color: Colors.white,
                    fontSize: 10,
                    fontWeight: FontWeight.w700,
                    height: 1.2,
                  ),
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }
}
