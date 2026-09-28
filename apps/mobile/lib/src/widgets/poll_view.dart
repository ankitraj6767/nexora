import 'package:flutter/material.dart';
import 'package:flutter/semantics.dart';

import '../core/api_exception.dart';
import '../l10n/generated/app_localizations.dart';
import '../models/post.dart';
import '../services/services.dart';
import '../theme/theme.dart';
import '../theme/tokens.dart';
import '../util/l10n_format.dart';
import 'states.dart';

/// A poll: choices while the viewer may vote, results once they have or the poll has closed.
///
/// Every decision about what to show is the server's. Results are hidden until the viewer votes (showing
/// them first measurably biases the answer) — the server withholds the counts rather than this widget
/// hiding them, and [Poll.resultsVisible] says which. While the poll is open ([Poll.canVote]) a voter may
/// change their ballot (`PUT …/vote`, which replaces it) or withdraw it (`DELETE …/vote`).
///
/// Not optimistic: a ballot is a small, explicit decision and the server's copy carries the new counts, so
/// the widget waits for it rather than inventing numbers. A vote refused because voting has just ended
/// (`410 POLL_CLOSED`) re-reads the post so the final result is shown instead of a stale ballot.
class PollView extends StatefulWidget {
  const PollView({super.key, required this.postId, required this.poll, this.onChanged});

  final String postId;
  final Poll poll;

  /// Called with the server's poll after every successful vote or withdrawal.
  final ValueChanged<Poll>? onChanged;

  @override
  State<PollView> createState() => _PollViewState();
}

class _PollViewState extends State<PollView> {
  late Poll _poll = widget.poll;

  /// The pending ballot on a multiple-choice poll, before Vote is tapped.
  final Set<String> _selection = {};

  /// True while a voter is replacing their ballot.
  bool _changing = false;
  bool _busy = false;

  @override
  void didUpdateWidget(covariant PollView oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (!identical(oldWidget.poll, widget.poll)) {
      _poll = widget.poll;
      _changing = false;
      _selection.clear();
    }
  }

  bool get _choosing => _poll.canVote && !_poll.isClosed && (!_poll.viewerHasVoted || _changing);

  Future<void> _vote(List<String> optionIds) async {
    if (_busy || optionIds.isEmpty) return;
    final l10n = L10n.of(context);
    final direction = Directionality.of(context);
    setState(() => _busy = true);
    try {
      final updated = await NexoraScope.of(context).posts.vote(widget.postId, _poll.id, optionIds);
      if (!mounted) return;
      _adopt(updated);
      SemanticsService.sendAnnouncement(View.of(context), l10n.pollVoteRecorded, direction);
    } catch (error) {
      await _refused(error);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _withdraw() async {
    if (_busy) return;
    final l10n = L10n.of(context);
    setState(() => _busy = true);
    try {
      final updated = await NexoraScope.of(context).posts.withdrawVote(widget.postId, _poll.id);
      if (!mounted) return;
      _adopt(updated);
      showMessage(context, l10n.pollVoteWithdrawn);
    } catch (error) {
      await _refused(error);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  void _adopt(Poll updated) {
    setState(() {
      _poll = updated;
      _changing = false;
      _selection.clear();
    });
    widget.onChanged?.call(updated);
  }

  Future<void> _refused(Object error) async {
    if (!mounted) return;
    final l10n = L10n.of(context);
    final closed = error is ApiException && (error.status == 410 || error.code == 'POLL_CLOSED');
    if (!closed) {
      showMessage(context, describeError(error), isError: true);
      return;
    }
    // Voting ended between loading the post and tapping. The server's current copy has the final counts;
    // without it, at least stop offering a ballot that can only be refused again.
    final services = NexoraScope.of(context);
    Poll next = _poll.asClosed();
    try {
      final fresh = (await services.posts.byId(widget.postId)).poll;
      if (fresh != null) next = fresh;
    } catch (_) {
      // Keep the locally closed copy.
    }
    if (!mounted) return;
    _adopt(next);
    showMessage(context, l10n.pollClosedNow, isError: true);
  }

  void _startChanging() {
    setState(() {
      _changing = true;
      _selection
        ..clear()
        ..addAll(_poll.viewerOptionIds);
    });
  }

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    final l10n = L10n.of(context);
    final poll = _poll;
    final question = poll.question?.trim() ?? '';

    final footer = [
      l10n.pollVotes(poll.totalVotes),
      if (poll.multipleChoice) l10n.pollMultipleChoice,
      if (poll.isClosed)
        l10n.pollFinalResult
      else if (poll.closesAt != null)
        l10n.pollClosesAt(dateTimeOf(context, poll.closesAt!))
      else
        l10n.pollOpen,
    ].join(' · ');

    return Semantics(
      container: true,
      label: question.isEmpty ? l10n.pollSemantics : '${l10n.pollSemantics}: $question',
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (question.isNotEmpty) ...[
            Text(question, style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 15)),
            const SizedBox(height: Space.x8),
          ],
          if (_choosing) ..._ballot(context) else ..._results(context),
          const SizedBox(height: Space.x4),
          Text(footer, style: TextStyle(color: colors.textSubtle, fontSize: 12)),
          if (_busy)
            const Padding(
              padding: EdgeInsetsDirectional.only(top: Space.x8),
              child: LinearProgressIndicator(minHeight: 2),
            ),
        ],
      ),
    );
  }

  List<Widget> _ballot(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final poll = _poll;
    return [
      if (poll.multipleChoice)
        Padding(
          padding: const EdgeInsetsDirectional.only(bottom: Space.x6),
          child: Text(l10n.pollChooseMany, style: TextStyle(color: colors.textMuted, fontSize: 12)),
        ),
      for (final option in poll.options)
        Padding(
          padding: const EdgeInsetsDirectional.only(bottom: Space.x6),
          child: poll.multipleChoice
              ? Material(
                  color: Colors.transparent,
                  shape: RoundedRectangleBorder(
                    side: BorderSide(
                      color: _selection.contains(option.id) ? colors.accent : colors.borderStrong,
                    ),
                    borderRadius: BorderRadius.circular(Radii.md),
                  ),
                  clipBehavior: Clip.antiAlias,
                  child: CheckboxListTile(
                    key: Key('poll-option-${option.id}'),
                    value: _selection.contains(option.id),
                    onChanged: _busy
                        ? null
                        : (checked) => setState(() {
                              if (checked ?? false) {
                                _selection.add(option.id);
                              } else {
                                _selection.remove(option.id);
                              }
                            }),
                    controlAffinity: ListTileControlAffinity.leading,
                    minTileHeight: 48,
                    contentPadding: const EdgeInsetsDirectional.only(start: Space.x4, end: Space.x12),
                    title: Text(option.label),
                  ),
                )
              : Semantics(
                  button: true,
                  selected: poll.viewerOptionIds.contains(option.id),
                  label: l10n.pollVoteFor(option.label),
                  excludeSemantics: true,
                  child: OutlinedButton(
                    key: Key('poll-option-${option.id}'),
                    onPressed: _busy ? null : () => _vote([option.id]),
                    style: OutlinedButton.styleFrom(
                      alignment: AlignmentDirectional.centerStart,
                      minimumSize: const Size.fromHeight(48),
                      side: BorderSide(
                        color: poll.viewerOptionIds.contains(option.id) ? colors.accent : colors.borderStrong,
                      ),
                    ),
                    child: Row(
                      children: [
                        if (poll.viewerOptionIds.contains(option.id)) ...[
                          Icon(Icons.check_circle, size: 16, color: colors.accent),
                          const SizedBox(width: Space.x6),
                        ],
                        Expanded(child: Text(option.label)),
                      ],
                    ),
                  ),
                ),
        ),
      Row(
        children: [
          if (poll.multipleChoice)
            FilledButton(
              key: const Key('poll-submit'),
              onPressed: _busy || _selection.isEmpty ? null : () => _vote(_selection.toList()),
              style: FilledButton.styleFrom(minimumSize: const Size(88, 48)),
              child: Text(l10n.pollVote),
            ),
          if (_changing)
            TextButton(
              onPressed: _busy ? null : () => setState(() => _changing = false),
              style: TextButton.styleFrom(minimumSize: const Size(48, 48)),
              child: Text(l10n.actionCancel),
            ),
        ],
      ),
    ];
  }

  List<Widget> _results(BuildContext context) {
    final l10n = L10n.of(context);
    final poll = _poll;
    final total = poll.totalVotes;
    return [
      for (final option in poll.options)
        _ResultRow(
          label: option.label,
          votes: option.voteCount,
          fraction: total == 0 || option.voteCount == null ? 0 : option.voteCount! / total,
          chosen: poll.viewerOptionIds.contains(option.id),
        ),
      if (poll.canVote && !poll.isClosed && poll.viewerHasVoted)
        Wrap(
          spacing: Space.x8,
          children: [
            TextButton.icon(
              key: const Key('poll-change'),
              onPressed: _busy ? null : _startChanging,
              icon: const Icon(Icons.edit_outlined, size: 16),
              label: Text(l10n.pollChangeVote),
              style: TextButton.styleFrom(minimumSize: const Size(48, 48)),
            ),
            TextButton.icon(
              key: const Key('poll-withdraw'),
              onPressed: _busy ? null : _withdraw,
              icon: const Icon(Icons.undo, size: 16),
              label: Text(l10n.pollWithdrawVote),
              style: TextButton.styleFrom(minimumSize: const Size(48, 48)),
            ),
          ],
        ),
    ];
  }
}

class _ResultRow extends StatelessWidget {
  const _ResultRow({required this.label, required this.votes, required this.fraction, required this.chosen});

  final String label;

  /// Null while the server withholds counts — rendered without a bar or percentage, never as 0%.
  final int? votes;
  final double fraction;
  final bool chosen;

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    final l10n = L10n.of(context);
    final percent = (fraction * 100).round();
    final count = votes;

    return Padding(
      padding: const EdgeInsetsDirectional.only(bottom: Space.x6),
      child: Semantics(
        label: count == null
            ? label
            : chosen
                ? l10n.pollResultLabelChosen(label, percent, count)
                : l10n.pollResultLabel(label, percent, count),
        excludeSemantics: true,
        child: Stack(
          children: [
            Container(
              height: 40,
              decoration: BoxDecoration(
                color: colors.surfaceSunken,
                borderRadius: BorderRadius.circular(Radii.md),
              ),
            ),
            if (count != null)
              FractionallySizedBox(
                widthFactor: fraction.clamp(0.0, 1.0),
                child: Container(
                  height: 40,
                  decoration: BoxDecoration(
                    color: chosen ? colors.accentSubtle : colors.surfaceHover,
                    borderRadius: BorderRadius.circular(Radii.md),
                  ),
                ),
              ),
            Container(
              height: 40,
              padding: const EdgeInsets.symmetric(horizontal: Space.x12),
              child: Row(
                children: [
                  if (chosen) ...[
                    Icon(Icons.check_circle, size: 15, color: colors.accent),
                    const SizedBox(width: Space.x6),
                  ],
                  Expanded(
                    child: Text(
                      label,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(fontSize: 14, fontWeight: chosen ? FontWeight.w600 : FontWeight.w400),
                    ),
                  ),
                  if (count != null) Text('$percent%', style: TextStyle(color: colors.textMuted, fontSize: 13)),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}
