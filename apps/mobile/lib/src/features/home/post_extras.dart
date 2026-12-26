import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/post.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/catalog_labels.dart';
import '../../util/l10n_format.dart';
import '../../widgets/states.dart';

/// The pieces of a post beyond its text that the composer, the edit sheet and the card share: the feeling
/// and place a post carries, and the time a scheduled one goes out.

/// Where a hashtag opens. Without the `#`, encoded, and lower-cased the way the server normalises tags.
String hashtagRoute(String tag) =>
    '/tags/${Uri.encodeComponent(tag.replaceFirst(RegExp(r'^#+'), '').toLowerCase())}';

/// The longest place name the server keeps (`location.name`, 160 code points).
const int kPlaceNameMaxChars = 160;

/// "😊 feeling happy · 📍 Bengaluru" under a post.
class PostContextLine extends StatelessWidget {
  const PostContextLine({super.key, this.feeling, this.place});

  final String? feeling;
  final String? place;

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final style = TextStyle(color: colors.textSubtle, fontSize: 12);
    final feelingKey = feeling;
    return Wrap(
      spacing: Space.x12,
      runSpacing: Space.x4,
      crossAxisAlignment: WrapCrossAlignment.center,
      children: [
        if (feelingKey != null)
          Semantics(
            label: l10n.postFeelingLine(feelingLabel(l10n, feelingKey)),
            excludeSemantics: true,
            child: Text(
              '${feelingEmoji[feelingKey] ?? ''} ${l10n.postFeelingLine(feelingLabel(l10n, feelingKey))}'.trim(),
              style: style,
            ),
          ),
        if (place != null)
          Semantics(
            label: l10n.postAtPlace(place!),
            excludeSemantics: true,
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                Icon(Icons.place_outlined, size: 14, color: colors.textSubtle),
                const SizedBox(width: Space.x4),
                Flexible(child: Text(place!, style: style, overflow: TextOverflow.ellipsis)),
              ],
            ),
          ),
      ],
    );
  }
}

/// The answer from [showFeelingPicker]: a key, or an explicit "no feeling".
class FeelingChoice {
  const FeelingChoice(this.key);

  /// Null means the person removed the feeling.
  final String? key;
}

/// A sheet of the server's feelings (`GET /meta/feelings`), grouped as the server groups them.
///
/// Returns null when dismissed, so "dismissed" and "removed" stay different answers.
Future<FeelingChoice?> showFeelingPicker(BuildContext context, {String? current, ValueListenable<bool>? retired}) {
  return showModalBottomSheet<FeelingChoice>(
    context: context,
    isScrollControlled: true,
    builder: (context) {
      if (retired == null) return _FeelingSheet(current: current);
      return ValueListenableBuilder<bool>(
        valueListenable: retired,
        builder: (context, changed, _) {
          if (!changed) return _FeelingSheet(current: current);
          final l10n = L10n.of(context);
          return SafeArea(child: Padding(padding: const EdgeInsets.all(Space.x16),
            child: Column(mainAxisSize: MainAxisSize.min, children: [
              Text(l10n.deleteAccountScreenSessionChanged),
              TextButton(onPressed: () => Navigator.of(context).pop(), child: Text(l10n.actionClose)),
            ])));
        },
      );
    },
  );
}

class _FeelingSheet extends StatefulWidget {
  const _FeelingSheet({this.current});

  final String? current;

  @override
  State<_FeelingSheet> createState() => _FeelingSheetState();
}

class _FeelingSheetState extends State<_FeelingSheet> {
  List<FeelingOption>? _options;
  Object? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() => _error = null);
    try {
      final options = await NexoraScope.of(context).posts.feelings();
      if (mounted) setState(() => _options = options);
    } catch (error) {
      if (mounted) setState(() => _error = error);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final options = _options;
    final groups = <String, List<FeelingOption>>{};
    for (final option in options ?? const <FeelingOption>[]) {
      groups.putIfAbsent(option.group, () => []).add(option);
    }

    return SafeArea(
      child: ConstrainedBox(
        constraints: BoxConstraints(maxHeight: MediaQuery.of(context).size.height * 0.75),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Padding(
              padding: const EdgeInsetsDirectional.fromSTEB(Space.x16, Space.x16, Space.x16, Space.x8),
              child: Semantics(
                header: true,
                child: Text(l10n.composerFeelingTitle, style: Theme.of(context).textTheme.titleMedium),
              ),
            ),
            Flexible(
              child: _error != null
                  ? ErrorStateView(error: _error!, onRetry: _load)
                  : options == null
                      ? const LoadingState()
                      : options.isEmpty
                          ? EmptyStateView(
                              title: l10n.composerFeelingEmpty,
                              message: l10n.composerFeelingEmptyBody,
                              icon: Icons.mood_outlined,
                            )
                          : ListView(
                              shrinkWrap: true,
                              padding: const EdgeInsetsDirectional.fromSTEB(Space.x16, 0, Space.x16, Space.x16),
                              children: [
                                if (widget.current != null)
                                  Align(
                                    alignment: AlignmentDirectional.centerStart,
                                    child: TextButton.icon(
                                      onPressed: () => Navigator.of(context).pop(const FeelingChoice(null)),
                                      icon: const Icon(Icons.close, size: 16),
                                      label: Text(l10n.composerFeelingRemove),
                                      style: TextButton.styleFrom(minimumSize: const Size(48, 48)),
                                    ),
                                  ),
                                for (final entry in groups.entries) ...[
                                  Padding(
                                    padding: const EdgeInsetsDirectional.only(top: Space.x8, bottom: Space.x4),
                                    child: Text(
                                      _groupLabel(l10n, entry.key),
                                      style: TextStyle(color: colors.textSubtle, fontSize: 12),
                                    ),
                                  ),
                                  Wrap(
                                    spacing: Space.x8,
                                    runSpacing: Space.x8,
                                    children: [
                                      for (final option in entry.value)
                                        ChoiceChip(
                                          key: Key('feeling-${option.key}'),
                                          selected: option.key == widget.current,
                                          materialTapTargetSize: MaterialTapTargetSize.padded,
                                          avatar: Text(option.emoji.isNotEmpty
                                              ? option.emoji
                                              : feelingEmoji[option.key] ?? ''),
                                          label: Text(feelingLabel(l10n, option.key)),
                                          onSelected: (_) => Navigator.of(context).pop(FeelingChoice(option.key)),
                                        ),
                                    ],
                                  ),
                                ],
                              ],
                            ),
            ),
          ],
        ),
      ),
    );
  }

  static String _groupLabel(L10n l10n, String group) => switch (group) {
        'POSITIVE' => l10n.feelingGroupPositive,
        'CALM' => l10n.feelingGroupCalm,
        'LOW' => l10n.feelingGroupLow,
        _ => group,
      };
}

/// Asks for a place name. Returns the trimmed name, an empty string for "remove", or null when dismissed.
///
/// A name only, no coordinates: the server accepts either, and a place somebody typed says exactly what
/// they chose to share, where a GPS fix would say more than they meant to.
Future<String?> showPlaceDialog(BuildContext context, {String? current, ValueListenable<bool>? retired}) async {
  final result = await showDialog<String>(
    context: context,
    builder: (context) => _PlaceDialog(current: current, retired: retired),
  );
  return retired?.value == true ? null : result;
}

class _PlaceDialog extends StatefulWidget {
  const _PlaceDialog({this.current, this.retired});
  final String? current;
  final ValueListenable<bool>? retired;
  @override
  State<_PlaceDialog> createState() => _PlaceDialogState();
}

class _PlaceDialogState extends State<_PlaceDialog> {
  late final _controller = TextEditingController(text: widget.current ?? '');
  @override
  void initState() {
    super.initState();
    widget.retired?.addListener(_retire);
    if (widget.retired?.value == true) _retire();
  }
  void _retire() {
    if (!mounted || widget.retired?.value != true) return;
    _controller.clear();
    setState(() {});
  }
  @override
  void dispose() {
    widget.retired?.removeListener(_retire);
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    if (widget.retired?.value == true) {
      return AlertDialog(
        content: Text(l10n.deleteAccountScreenSessionChanged),
        actions: [TextButton(onPressed: () => Navigator.of(context).pop(), child: Text(l10n.actionClose))],
      );
    }
    return AlertDialog(
      title: Text(l10n.composerLocationTitle),
      content: TextField(
        key: const Key('place-name'),
        controller: _controller,
        autofocus: true,
        maxLength: kPlaceNameMaxChars,
        textCapitalization: TextCapitalization.words,
        decoration: InputDecoration(
          hintText: l10n.composerLocationHint,
          prefixIcon: const Icon(Icons.place_outlined),
        ),
      ),
      actions: [
        if (widget.current != null && widget.current!.isNotEmpty)
          TextButton(onPressed: () => Navigator.of(context).pop(''), child: Text(l10n.actionRemove)),
        TextButton(onPressed: () => Navigator.of(context).pop(), child: Text(l10n.actionCancel)),
        TextButton(onPressed: () => Navigator.of(context).pop(_controller.text.trim()), child: Text(l10n.actionDone)),
      ],
    );
  }
}

/// The server's scheduling bounds: at least five minutes and at most 90 days ahead.
const Duration kScheduleMinLead = Duration(minutes: 5);
const Duration kScheduleMaxLead = Duration(days: 90);

/// Picks a publication time in the device's zone, within the server's bounds. Null when cancelled.
///
/// A time too soon is moved up to the earliest allowed rather than refused, with a message, because the
/// most common "too soon" is a person choosing the current minute.
Future<DateTime?> pickScheduleTime(BuildContext context, {
  DateTime? initial,
  ValueListenable<bool>? retired,
}) async {
  if (retired?.value == true) return null;
  final l10n = L10n.of(context);
  final now = DateTime.now();
  final earliest = now.add(kScheduleMinLead + const Duration(minutes: 1));
  final latest = now.add(kScheduleMaxLead - const Duration(minutes: 1));
  final start = initial != null && initial.isAfter(earliest) ? initial.toLocal() : earliest.add(const Duration(hours: 1));

  Widget scopedPicker(BuildContext context, Widget? child) {
    if (retired == null) return child!;
    return ValueListenableBuilder<bool>(
      valueListenable: retired,
      builder: (context, isRetired, _) => isRetired ? AlertDialog(
        content: Text(l10n.deleteAccountScreenSessionChanged),
        actions: [TextButton(onPressed: () => Navigator.of(context).pop(), child: Text(l10n.actionClose))],
      ) : child!,
    );
  }

  final day = await showDatePicker(
    context: context,
    initialDate: start.isAfter(latest) ? latest : start,
    firstDate: DateTime(earliest.year, earliest.month, earliest.day),
    lastDate: latest,
    helpText: l10n.composerScheduleTitle,
    builder: scopedPicker,
  );
  if (day == null || !context.mounted || retired?.value == true) return null;
  final time = await showTimePicker(context: context, initialTime: TimeOfDay.fromDateTime(start), builder: scopedPicker);
  if (time == null || !context.mounted || retired?.value == true) return null;

  var chosen = DateTime(day.year, day.month, day.day, time.hour, time.minute);
  if (chosen.isBefore(earliest)) {
    chosen = earliest;
    showMessage(context, l10n.composerScheduleMovedUp(dateTimeOf(context, chosen)));
  } else if (chosen.isAfter(latest)) {
    chosen = latest;
    showMessage(context, l10n.composerScheduleTooFar);
  }
  return chosen;
}

/// A removable chip for a chosen extra: a feeling, a place or a schedule.
class ExtraChip extends StatelessWidget {
  const ExtraChip({
    super.key,
    required this.label,
    required this.onTap,
    required this.onRemove,
    required this.removeLabel,
    this.leading,
  });

  final String label;
  final Widget? leading;
  final VoidCallback? onTap;
  final VoidCallback? onRemove;
  final String removeLabel;

  @override
  Widget build(BuildContext context) {
    return InputChip(
      avatar: leading,
      label: Text(label, overflow: TextOverflow.ellipsis),
      onPressed: onTap,
      onDeleted: onRemove,
      deleteButtonTooltipMessage: removeLabel,
      materialTapTargetSize: MaterialTapTargetSize.padded,
    );
  }
}
