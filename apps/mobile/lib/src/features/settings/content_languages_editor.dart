import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/account_preferences.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';

/// The ordered "languages you read" picker (V1073), shared by Settings → Language and region and the
/// onboarding language step — the mobile twin of the web's `ContentLanguagesField`.
///
/// An ordered list rather than a set of checkboxes, because order is the preference: the first is the
/// language read most. Each row has move up / move down / remove buttons (48 dp, labelled with the
/// language), and "Add a language" opens the languages not chosen yet. At [maxContentLanguages] the add
/// button is disabled with the reason said beside it, rather than left for the server to refuse.
class ContentLanguagesEditor extends StatefulWidget {
  const ContentLanguagesEditor({
    super.key,
    required this.value,
    required this.onChanged,
    this.enabled = true,
    this.help,
    this.scopeCurrent,
  });

  /// ISO 639-1 codes, most preferred first.
  final List<String> value;
  final ValueChanged<List<String>> onChanged;
  final bool enabled;

  /// Overrides the settings wording, for onboarding.
  final String? help;
  final bool Function()? scopeCurrent;

  @override
  State<ContentLanguagesEditor> createState() => _ContentLanguagesEditorState();
}

class _ContentLanguagesEditorState extends State<ContentLanguagesEditor> {
  Route<dynamic>? _sheetRoute;
  NavigatorState? _sheetNavigator;
  bool _opening = false;
  List<String> get value => widget.value;
  bool get enabled =>
      mounted && widget.enabled && (widget.scopeCurrent?.call() ?? true);
  String? get help => widget.help;

  void _retireSheet() {
    final route = _sheetRoute, navigator = _sheetNavigator;
    if (route == null || navigator == null) return;
    _sheetRoute = null;
    _sheetNavigator = null;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (navigator.mounted && route.isActive) navigator.removeRoute(route);
    });
  }

  @override
  void didUpdateWidget(ContentLanguagesEditor oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (!enabled || !listEquals(oldWidget.value, widget.value)) _retireSheet();
  }

  @override
  void dispose() {
    _retireSheet();
    super.dispose();
  }

  void onChanged(List<String> next) {
    if (enabled) widget.onChanged(next);
  }

  Future<void> _add(BuildContext context) async {
    if (!enabled || _opening) return;
    _opening = true;
    final base = List<String>.unmodifiable(value);
    final l10n = L10n.of(context);
    final remaining = [
      for (final option in contentLanguageCodes)
        if (!value.contains(option.$1)) option,
    ];
    final chosen = await showModalBottomSheet<String>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (sheetContext) {
        _sheetRoute = ModalRoute.of(sheetContext);
        _sheetNavigator = Navigator.of(sheetContext);
        if (!enabled || !listEquals(base, value)) {
          _retireSheet();
          return const SizedBox.shrink();
        }
        return SafeArea(
          child: ConstrainedBox(
            constraints: BoxConstraints(
              maxHeight: MediaQuery.sizeOf(sheetContext).height * 0.7,
            ),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Padding(
                  padding: const EdgeInsets.symmetric(horizontal: Space.x16),
                  child: Semantics(
                    header: true,
                    child: Text(
                      l10n.contentLanguagesChoose,
                      style: Theme.of(sheetContext).textTheme.titleMedium,
                    ),
                  ),
                ),
                const SizedBox(height: Space.x8),
                Flexible(
                  child: ListView(
                    shrinkWrap: true,
                    children: [
                      for (final (code, name) in remaining)
                        ListTile(
                          key: Key('content-language-option-$code'),
                          minTileHeight: kTapTarget,
                          title: Text(name),
                          onTap: () {
                            if (enabled && listEquals(base, value)) {
                              Navigator.of(sheetContext).pop(code);
                            }
                          },
                        ),
                    ],
                  ),
                ),
              ],
            ),
          ),
        );
      },
    );
    _opening = false;
    _sheetRoute = null;
    _sheetNavigator = null;
    if (!enabled ||
        !listEquals(base, value) ||
        chosen == null ||
        value.contains(chosen) ||
        value.length >= maxContentLanguages) {
      return;
    }
    onChanged([...value, chosen]);
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final full = value.length >= maxContentLanguages;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Semantics(
          header: true,
          child: Text(
            l10n.contentLanguagesTitle,
            style: Theme.of(context).textTheme.titleMedium,
          ),
        ),
        const SizedBox(height: Space.x4),
        Text(
          help ?? l10n.contentLanguagesHelp,
          style: TextStyle(color: colors.textMuted, fontSize: 12, height: 1.4),
        ),
        const SizedBox(height: Space.x8),
        if (value.isEmpty)
          Padding(
            padding: const EdgeInsets.symmetric(vertical: Space.x8),
            child: Text(
              l10n.contentLanguagesEmpty,
              style: TextStyle(color: colors.textMuted, fontSize: 13),
            ),
          )
        else
          for (var index = 0; index < value.length; index++)
            _row(context, l10n, index),
        Row(
          children: [
            TextButton.icon(
              key: const Key('content-languages-add'),
              onPressed: enabled && !full ? () => _add(context) : null,
              icon: const Icon(Icons.add),
              label: Text(l10n.contentLanguagesAdd),
              style: TextButton.styleFrom(
                minimumSize: const Size(0, kTapTarget),
              ),
            ),
          ],
        ),
        if (full)
          Semantics(
            liveRegion: true,
            child: Text(
              l10n.contentLanguagesMax(maxContentLanguages),
              style: TextStyle(color: colors.textMuted, fontSize: 12),
            ),
          ),
      ],
    );
  }

  Widget _row(BuildContext context, L10n l10n, int index) {
    final code = value[index];
    final name = contentLanguageName(code);
    final colors = context.colors;
    return Row(
      key: Key('content-language-$code'),
      children: [
        SizedBox(
          width: 28,
          child: ExcludeSemantics(
            child: Text(
              '${index + 1}.',
              style: TextStyle(color: colors.textMuted, fontSize: 12),
            ),
          ),
        ),
        Expanded(child: Text(name, overflow: TextOverflow.ellipsis)),
        IconButton(
          tooltip: l10n.contentLanguagesMoveUp(name),
          onPressed: enabled && index > 0
              ? () => onChanged(moveListItem(value, index, -1))
              : null,
          icon: const Icon(Icons.arrow_upward),
        ),
        IconButton(
          tooltip: l10n.contentLanguagesMoveDown(name),
          onPressed: enabled && index < value.length - 1
              ? () => onChanged(moveListItem(value, index, 1))
              : null,
          icon: const Icon(Icons.arrow_downward),
        ),
        IconButton(
          tooltip: l10n.contentLanguagesRemove(name),
          onPressed: enabled
              ? () => onChanged([...value]..removeAt(index))
              : null,
          icon: const Icon(Icons.close),
        ),
      ],
    );
  }
}
