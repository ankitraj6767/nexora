import 'package:flutter/material.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';

/// `posts.api.CommunityRemovalReason`, in the order a moderator reaches for them (V1078).
const communityRemovalReasons = ['BREAKS_RULES', 'OFF_TOPIC', 'SPAM', 'HARASSMENT', 'OTHER'];

/// `CommunityPostRemovalService.NOTE_MAX`.
const communityRemovalNoteMax = 400;

/// The words for a removal reason. A reason added on the server after this app shipped is still shown,
/// sentence-cased, rather than hidden — the author is owed the reason.
String communityRemovalReasonLabel(L10n l10n, String reason) => switch (reason) {
      'BREAKS_RULES' => l10n.communityRemoveReasonBreaksRules,
      'OFF_TOPIC' => l10n.communityRemoveReasonOffTopic,
      'SPAM' => l10n.communityRemoveReasonSpam,
      'HARASSMENT' => l10n.communityRemoveReasonHarassment,
      'OTHER' => l10n.communityRemoveReasonOther,
      _ => reason.isEmpty
          ? reason
          : '${reason[0]}${reason.substring(1).toLowerCase().replaceAll('_', ' ')}',
    };

/// What a moderator chose in [CommunityRemovalSheet].
class CommunityRemovalChoice {
  const CommunityRemovalChoice({required this.reason, this.note});

  final String reason;

  /// For co-moderators only; null when blank.
  final String? note;
}

/// The reason sheet behind a moderator's "Remove from community" (V1078).
///
/// The reason is required and nothing is preselected: it is shown to the author as the community's decision, and
/// an accidental tap must not choose "Harassment" for them. Both fields say who reads them, because the reason goes
/// to the author and the note only to co-moderators. Pops a [CommunityRemovalChoice], or null when dismissed.
class CommunityRemovalSheet extends StatefulWidget {
  const CommunityRemovalSheet({super.key});

  @override
  State<CommunityRemovalSheet> createState() => _CommunityRemovalSheetState();
}

class _CommunityRemovalSheetState extends State<CommunityRemovalSheet> {
  String? _reason;
  final _note = TextEditingController();

  @override
  void dispose() {
    _note.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final noteLength = _note.text.trim().characters.length;
    final noteOver = noteLength > communityRemovalNoteMax;

    return SafeArea(
      child: Padding(
        padding: EdgeInsets.only(bottom: MediaQuery.viewInsetsOf(context).bottom),
        child: SingleChildScrollView(
          padding: const EdgeInsets.fromLTRB(Space.x16, 0, Space.x16, Space.x16),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            mainAxisSize: MainAxisSize.min,
            children: [
              Semantics(
                header: true,
                child: Text(l10n.communityRemoveTitle, style: Theme.of(context).textTheme.titleMedium),
              ),
              const SizedBox(height: Space.x8),
              Text(l10n.communityRemoveLead, style: TextStyle(color: colors.textMuted, fontSize: 13)),
              const SizedBox(height: Space.x16),
              Text(l10n.communityRemoveReasonHeading, style: const TextStyle(fontWeight: FontWeight.w600)),
              RadioGroup<String>(
                groupValue: _reason,
                onChanged: (value) => setState(() => _reason = value),
                child: Column(
                  children: [
                    for (final reason in communityRemovalReasons)
                      RadioListTile<String>(
                        key: Key('community-remove-reason-$reason'),
                        value: reason,
                        contentPadding: EdgeInsets.zero,
                        title: Text(communityRemovalReasonLabel(l10n, reason)),
                      ),
                  ],
                ),
              ),
              const SizedBox(height: Space.x8),
              TextField(
                key: const Key('community-remove-note'),
                controller: _note,
                minLines: 2,
                maxLines: 4,
                onChanged: (_) => setState(() {}),
                decoration: InputDecoration(
                  labelText: l10n.communityRemoveNote,
                  helperText: l10n.communityRemoveNoteHelp,
                  helperMaxLines: 3,
                  errorText: noteOver ? '${communityRemovalNoteMax - noteLength}' : null,
                ),
              ),
              const SizedBox(height: Space.x16),
              Row(
                mainAxisAlignment: MainAxisAlignment.end,
                children: [
                  TextButton(
                    onPressed: () => Navigator.of(context).pop(),
                    child: Text(l10n.actionCancel),
                  ),
                  const SizedBox(width: Space.x8),
                  FilledButton(
                    key: const Key('community-remove-submit'),
                    style: FilledButton.styleFrom(
                      backgroundColor: colors.danger,
                      minimumSize: const Size(48, 48),
                    ),
                    onPressed: _reason == null || noteOver
                        ? null
                        : () {
                            final note = _note.text.trim();
                            Navigator.of(context).pop(
                              CommunityRemovalChoice(reason: _reason!, note: note.isEmpty ? null : note),
                            );
                          },
                    child: Text(l10n.communityRemoveSubmit),
                  ),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }
}
