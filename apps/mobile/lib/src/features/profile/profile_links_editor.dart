import 'package:flutter/material.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/profile.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/profile_link_rules.dart';

/// The profile links editor (V1074): up to five rows of address + optional label that can be added, removed
/// and moved — the mobile twin of the web's `ProfileLinksEditor`.
///
/// Owns one pair of text controllers per row, so moving a row moves its controllers with it (rows are keyed
/// by the row object, not the index) and the caret never jumps into a neighbour. Every change reports the
/// whole list through [onChanged]. Problems are the server's rules run locally ([ProfileLinkRules.problems])
/// and shown under the row; [serverProblems] are the server's own refusals, already mapped to rows, which
/// the parent clears on the next edit.
class ProfileLinksEditor extends StatefulWidget {
  const ProfileLinksEditor({
    super.key,
    required this.initial,
    required this.onChanged,
    this.serverProblems = const {},
    this.enabled = true,
  });

  final List<ProfileLink> initial;
  final ValueChanged<List<ProfileLink>> onChanged;

  /// Row index → problem, and -1 for a whole-list problem.
  final Map<int, ProfileLinkProblem> serverProblems;
  final bool enabled;

  @override
  State<ProfileLinksEditor> createState() => _ProfileLinksEditorState();
}

class _LinkRow {
  _LinkRow(ProfileLink link)
      : url = TextEditingController(text: link.url),
        label = TextEditingController(text: link.label ?? '');

  final TextEditingController url;
  final TextEditingController label;

  ProfileLink get value => ProfileLink(url: url.text, label: label.text);

  void dispose() {
    url.dispose();
    label.dispose();
  }
}

class _ProfileLinksEditorState extends State<ProfileLinksEditor> {
  late final List<_LinkRow> _rows = [for (final link in widget.initial) _LinkRow(link)];

  @override
  void dispose() {
    for (final row in _rows) {
      row.dispose();
    }
    super.dispose();
  }

  List<ProfileLink> get _links => [for (final row in _rows) row.value];

  void _changed() {
    setState(() {});
    widget.onChanged(_links);
  }

  void _add() {
    if (_rows.length >= ProfileLinkRules.maxLinks) return;
    _rows.add(_LinkRow(const ProfileLink(url: '')));
    _changed();
  }

  void _remove(int index) {
    _rows.removeAt(index).dispose();
    _changed();
  }

  void _move(int index, int delta) {
    final target = index + delta;
    if (target < 0 || target >= _rows.length) return;
    final row = _rows.removeAt(index);
    _rows.insert(target, row);
    _changed();
  }

  static String _problemText(L10n l10n, ProfileLinkProblem problem) => switch (problem) {
        ProfileLinkProblem.required => l10n.editProfileLinkRequired,
        ProfileLinkProblem.invalid => l10n.editProfileLinkInvalid,
        ProfileLinkProblem.duplicate => l10n.editProfileLinkDuplicate,
        ProfileLinkProblem.labelTooLong => l10n.editProfileLinkLabelTooLong(ProfileLinkRules.labelMax),
        ProfileLinkProblem.labelInvalid => l10n.editProfileLinkLabelInvalid,
        ProfileLinkProblem.tooMany => l10n.editProfileLinksMax(ProfileLinkRules.maxLinks),
      };

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final local = ProfileLinkRules.problems(_links);
    final full = _rows.length >= ProfileLinkRules.maxLinks;
    final listProblem = widget.serverProblems[-1];
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Semantics(
          header: true,
          child: Text(l10n.editProfileLinksTitle, style: Theme.of(context).textTheme.titleSmall),
        ),
        const SizedBox(height: Space.x4),
        Text(
          l10n.editProfileLinksHelp(ProfileLinkRules.maxLinks),
          style: TextStyle(color: colors.textMuted, fontSize: 12, height: 1.4),
        ),
        const SizedBox(height: Space.x8),
        if (_rows.isEmpty)
          Padding(
            padding: const EdgeInsets.symmetric(vertical: Space.x4),
            child: Text(l10n.editProfileLinksEmpty, style: TextStyle(color: colors.textMuted, fontSize: 13)),
          ),
        for (var index = 0; index < _rows.length; index++)
          _row(context, l10n, index, widget.serverProblems[index] ?? local[index]),
        Row(
          children: [
            TextButton.icon(
              key: const Key('profile-links-add'),
              onPressed: widget.enabled && !full ? _add : null,
              icon: const Icon(Icons.add_link),
              label: Text(l10n.editProfileLinkAdd),
              style: TextButton.styleFrom(minimumSize: const Size(0, kTapTarget)),
            ),
          ],
        ),
        if (full)
          Text(
            l10n.editProfileLinksMax(ProfileLinkRules.maxLinks),
            style: TextStyle(color: colors.textMuted, fontSize: 12),
          ),
        if (listProblem != null)
          Semantics(
            liveRegion: true,
            child: Text(_problemText(l10n, listProblem), style: TextStyle(color: colors.danger, fontSize: 12)),
          ),
      ],
    );
  }

  Widget _row(BuildContext context, L10n l10n, int index, ProfileLinkProblem? problem) {
    final row = _rows[index];
    final n = index + 1;
    final labelProblem = problem == ProfileLinkProblem.labelTooLong || problem == ProfileLinkProblem.labelInvalid;
    final message = problem == null ? null : _problemText(l10n, problem);
    return Container(
      key: ObjectKey(row),
      margin: const EdgeInsets.only(bottom: Space.x12),
      padding: const EdgeInsets.all(Space.x12),
      decoration: BoxDecoration(
        border: Border.all(color: context.colors.border),
        borderRadius: BorderRadius.circular(Radii.md),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(l10n.editProfileLinkRow(n),
              style: TextStyle(color: context.colors.textMuted, fontSize: 12, fontWeight: FontWeight.w500)),
          TextField(
            key: Key('profile-link-url-$index'),
            controller: row.url,
            enabled: widget.enabled,
            keyboardType: TextInputType.url,
            autocorrect: false,
            maxLength: ProfileLinkRules.urlMax,
            decoration: InputDecoration(
              labelText: l10n.editProfileLinkUrl,
              hintText: 'https://',
              counterText: '',
              errorText: labelProblem ? null : message,
            ),
            onChanged: (_) => _changed(),
          ),
          const SizedBox(height: Space.x8),
          TextField(
            key: Key('profile-link-label-$index'),
            controller: row.label,
            enabled: widget.enabled,
            decoration: InputDecoration(
              labelText: l10n.editProfileLinkLabel,
              errorText: labelProblem ? message : null,
            ),
            onChanged: (_) => _changed(),
          ),
          Row(
            mainAxisAlignment: MainAxisAlignment.end,
            children: [
              IconButton(
                tooltip: l10n.editProfileLinkMoveUp(n),
                onPressed: widget.enabled && index > 0 ? () => _move(index, -1) : null,
                icon: const Icon(Icons.arrow_upward),
              ),
              IconButton(
                tooltip: l10n.editProfileLinkMoveDown(n),
                onPressed: widget.enabled && index < _rows.length - 1 ? () => _move(index, 1) : null,
                icon: const Icon(Icons.arrow_downward),
              ),
              IconButton(
                key: Key('profile-link-remove-$index'),
                tooltip: l10n.editProfileLinkRemove(n),
                onPressed: widget.enabled ? () => _remove(index) : null,
                icon: Icon(Icons.delete_outline, color: context.colors.danger),
              ),
            ],
          ),
        ],
      ),
    );
  }
}
