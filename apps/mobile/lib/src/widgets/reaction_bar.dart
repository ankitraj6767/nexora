import 'package:flutter/material.dart';

import '../l10n/generated/app_localizations.dart';
import '../models/comment.dart';
import '../theme/theme.dart';
import '../theme/tokens.dart';

/// Maps a reaction key to an icon and a label.
///
/// Falls back rather than failing on an unrecognised key, because the reaction set is server-configured
/// and a client that cannot render a seventh type would show a count of 5 with 4 visible reactions.
class ReactionVisuals {
  const ReactionVisuals._();

  static IconData icon(String key) => switch (key) {
        'LIKE' => Icons.thumb_up_alt_rounded,
        'LOVE' => Icons.favorite_rounded,
        'LAUGH' => Icons.sentiment_very_satisfied_rounded,
        'WOW' => Icons.sentiment_satisfied_alt_rounded,
        'SAD' => Icons.sentiment_dissatisfied_rounded,
        'SUPPORT' => Icons.volunteer_activism_rounded,
        _ => Icons.emoji_emotions_rounded,
      };

  static String label(L10n l10n, String key) => switch (key) {
        'LIKE' => l10n.reactionsLike,
        'LOVE' => l10n.reactionsLove,
        'LAUGH' => l10n.reactionsLaugh,
        'WOW' => l10n.reactionsWow,
        'SAD' => l10n.reactionsSad,
        'SUPPORT' => l10n.reactionsSupport,
        // A type the server added after this build: its key, title-cased, rather than nothing.
        _ => key
            .split('_')
            .map((word) => word.isEmpty
                ? word
                : '${word[0]}${word.substring(1).toLowerCase()}')
            .join(' '),
      };

  static Color colour(BuildContext context, String key) =>
      NexoraColors.reaction[key] ?? context.colors.accent;
}

/// The long-press reaction picker.
///
/// Long-press rather than a persistent row of six: the row costs vertical space on every card in the
/// feed and the overwhelming majority of reactions are the default one. Tap gives the default, long-press
/// opens the full set — which is also why the default must be reachable without the picker at all.
Future<String?> showReactionPicker(
  BuildContext context, {
  required List<ReactionType> types,
  String? current,
  Widget Function(Widget child)? wrap,
}) {
  return showModalBottomSheet<String>(
    context: context,
    backgroundColor: Colors.transparent,
    builder: (context) {
      final colors = context.colors;
      final content = SafeArea(
        child: Container(
          margin: const EdgeInsets.all(Space.x12),
          padding: const EdgeInsets.symmetric(vertical: Space.x8, horizontal: Space.x4),
          decoration: BoxDecoration(
            color: colors.surfaceRaised,
            borderRadius: BorderRadius.circular(Radii.xl),
            border: Border.all(color: colors.border),
          ),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Wrap(
                alignment: WrapAlignment.center,
                children: [
                  for (final type in types)
                    _PickerButton(
                      reaction: type.key,
                      selected: current == type.key,
                      onTap: () => Navigator.of(context).pop(type.key),
                    ),
                ],
              ),
              if (current != null) ...[
                Divider(color: colors.border, height: Space.x16),
                // Passing the empty string rather than null, because null is indistinguishable from
                // dismissing the sheet and "remove my reaction" must be a decision, not a cancellation.
                TextButton(
                  onPressed: () => Navigator.of(context).pop(''),
                  child: Text(L10n.of(context).reactionsRemove),
                ),
              ],
            ],
          ),
        ),
      );
      return wrap?.call(content) ?? content;
    },
  );
}

class _PickerButton extends StatelessWidget {
  const _PickerButton({required this.reaction, required this.selected, required this.onTap});

  final String reaction;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    final tint = ReactionVisuals.colour(context, reaction);
    return Semantics(
      selected: selected,
      button: true,
      label: ReactionVisuals.label(L10n.of(context), reaction),
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(Radii.lg),
        child: Container(
          width: 76,
          padding: const EdgeInsets.symmetric(vertical: Space.x12, horizontal: Space.x4),
          decoration: BoxDecoration(
            color: selected ? colors.accentSubtle : Colors.transparent,
            borderRadius: BorderRadius.circular(Radii.lg),
          ),
          child: Column(
            children: [
              Icon(ReactionVisuals.icon(reaction), color: tint, size: 26),
              const SizedBox(height: Space.x6),
              Text(
                ReactionVisuals.label(L10n.of(context), reaction),
                textAlign: TextAlign.center,
                style: TextStyle(fontSize: 11, color: colors.textMuted),
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// A row action: an icon, a count, and an optional long-press.
class ActionButton extends StatelessWidget {
  const ActionButton({
    super.key,
    required this.icon,
    required this.label,
    this.onTap,
    this.onLongPress,
    this.active = false,
    this.activeColor,
    this.semanticLabel,
  });

  final IconData icon;
  final String label;
  final VoidCallback? onTap;
  final VoidCallback? onLongPress;
  final bool active;
  final Color? activeColor;
  final String? semanticLabel;

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    final color = active ? (activeColor ?? colors.accent) : colors.textMuted;
    return Semantics(
      button: true,
      label: semanticLabel,
      child: InkWell(
        onTap: onTap,
        onLongPress: onLongPress,
        borderRadius: BorderRadius.circular(Radii.full),
        child: ConstrainedBox(
          // 44px floor from WCAG 2.5.5. A 24px icon with 6px padding is 36 and fails, which is the most
          // common tap-target miss in a dense feed row.
          constraints: const BoxConstraints(minHeight: kTapTarget, minWidth: kTapTarget),
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: Space.x8, vertical: Space.x6),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              mainAxisAlignment: MainAxisAlignment.center,
              children: [
                Icon(icon, size: 18, color: color),
                if (label.isNotEmpty) ...[
                  const SizedBox(width: Space.x6),
                  Text(label, style: TextStyle(color: color, fontSize: 13)),
                ],
              ],
            ),
          ),
        ),
      ),
    );
  }
}
