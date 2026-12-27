import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/semantics.dart';

import '../core/api_exception.dart';
import '../l10n/generated/app_localizations.dart';
import '../models/post.dart';
import '../services/services.dart';
import '../services/session_controller.dart';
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
  const PollView({
    super.key,
    required this.postId,
    required this.poll,
    this.onChanged,
  });

  final String postId;
  final Poll poll;

  /// Called with the server's poll after every successful vote or withdrawal.
  final ValueChanged<Poll>? onChanged;

  @override
  State<PollView> createState() => _PollViewState();
}

class _PollViewState extends State<PollView> {
  late Poll _poll;
  late final Services _services;
  late final String? _owner;
  late final int _session;
  late int _projectionEpoch;
  StreamSubscription<void>? _credentials;
  Timer? _deadline;
  int _generation = 0;
  bool _needsReview = false;
  bool _closedKnown = false;
  bool _attempted = false;
  final Set<String> _selection = {};
  bool _changing = false;
  bool _busy = false;

  bool get _ownerCurrent =>
      mounted &&
      _owner != null &&
      _services.api.hasSession &&
      _services.session.status == AuthStatus.signedIn &&
      _services.session.profileCacheOwner == _owner &&
      _services.api.sessionGeneration == _session;
  bool get _projectionCurrent =>
      _ownerCurrent &&
      _projectionEpoch == _services.api.credentialEpoch &&
      _poll.confirmed;
  bool get _canMutate => _projectionCurrent && _services.session.isValidated;
  bool get _actionsDisabled => _busy || !_canMutate || _needsReview;
  bool get _choosing =>
      _poll.canVote && !_poll.isClosed && (!_poll.viewerHasVoted || _changing);

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _owner = _services.session.profileCacheOwner;
    _session = _services.api.sessionGeneration;
    _projectionEpoch = _services.api.credentialEpoch;
    _poll = widget.poll;
    _needsReview = !_poll.confirmed || (_poll.isClosed && !_poll.closed);
    _closedKnown = _poll.isClosed && !_poll.closed;
    _services.session.addListener(_scopeChanged);
    _credentials = _services.api.credentialEpochChanges.listen(
      (_) => _scopeChanged(),
    );
    _scheduleDeadline();
  }

  @override
  void didUpdateWidget(covariant PollView oldWidget) {
    super.didUpdateWidget(oldWidget);
    final changedTarget =
        oldWidget.postId != widget.postId ||
        oldWidget.poll.id != widget.poll.id;
    if (!changedTarget && identical(oldWidget.poll, widget.poll)) return;
    _generation++;
    _deadline?.cancel();
    final preserveReview =
        !changedTarget && (_needsReview || (_busy && _attempted));
    _busy = false;
    _attempted = false;
    _changing = false;
    _selection.clear();
    if (changedTarget || _projectionEpoch == _services.api.credentialEpoch) {
      _poll = widget.poll;
      _projectionEpoch = _services.api.credentialEpoch;
    }
    _needsReview =
        preserveReview ||
        !_projectionCurrent ||
        (_poll.isClosed && !_poll.closed);
    _closedKnown =
        (_closedKnown && !changedTarget) || (_poll.isClosed && !_poll.closed);
    _scheduleDeadline();
  }

  void _scopeChanged() {
    if (!mounted) return;
    if (_ownerCurrent &&
        _projectionEpoch == _services.api.credentialEpoch &&
        (!_busy || _services.session.isValidated)) {
      setState(() {});
      return;
    }
    _generation++;
    _deadline?.cancel();
    setState(() {
      _selection.clear();
      _changing = false;
      _busy = false;
      _attempted = false;
      _needsReview = true;
      _closedKnown = false;
    });
  }

  void _scheduleDeadline() {
    _deadline?.cancel();
    final end = _poll.closesAt;
    if (!_projectionCurrent || _poll.closed || end == null) return;
    final duration = end.difference(DateTime.now().toUtc());
    if (duration <= Duration.zero) {
      _needsReview = true;
      _closedKnown = true;
      return;
    }
    final generation = _generation;
    _deadline = Timer(duration, () {
      if (!mounted || !_projectionCurrent || generation != _generation) return;
      // The local clock retires voting only. It cannot reveal withheld
      // counts or turn running results into final server results.
      setState(() {
        _needsReview = true;
        _closedKnown = true;
        _changing = false;
        _selection.clear();
      });
    });
  }

  @override
  void dispose() {
    _deadline?.cancel();
    _credentials?.cancel();
    _services.session.removeListener(_scopeChanged);
    super.dispose();
  }

  Future<void> _vote(List<String> optionIds) => _write(optionIds);
  Future<void> _withdraw() => _write(null);

  Future<void> _write(List<String>? options) async {
    if (_actionsDisabled || (options != null && options.isEmpty)) return;
    final selected = _poll,
        postId = widget.postId,
        epoch = _services.api.credentialEpoch;
    if (!selected.canVote || selected.isClosed || _closedKnown) {
      setState(() {
        _needsReview = true;
        _closedKnown = true;
      });
      return;
    }
    if (options == null && !selected.viewerHasVoted) return;
    final generation = ++_generation;
    _deadline?.cancel();
    bool scope() =>
        _ownerCurrent &&
        _services.session.isValidated &&
        _services.api.credentialEpoch == epoch &&
        generation == _generation &&
        widget.postId == postId &&
        widget.poll.id == selected.id;
    bool current() => scope() && identical(_poll, selected);
    final l10n = L10n.of(context), direction = Directionality.of(context);
    setState(() {
      _busy = true;
      _attempted = true;
    });
    try {
      final updated = options == null
          ? await _services.posts.withdrawVoteExact(
              postId,
              selected,
              scopeCurrent: current,
            )
          : await _services.posts.voteExact(
              postId,
              selected,
              List.unmodifiable(options),
              scopeCurrent: current,
            );
      if (!mounted || !current()) return;
      _adopt(updated, epoch);
      if (!mounted || !scope()) return;
      if (options == null) {
        showMessage(context, l10n.pollVoteWithdrawn);
      } else {
        SemanticsService.sendAnnouncement(
          View.of(context),
          l10n.pollVoteRecorded,
          direction,
        );
      }
    } catch (error) {
      if (!mounted || !current()) return;
      final closed =
          error is ApiException &&
          error.status == 410 &&
          error.code == 'POLL_CLOSED';
      if (closed) {
        setState(() {
          _needsReview = true;
          _closedKnown = true;
        });
        try {
          final fresh = await _services.posts.readPollExact(
            postId,
            selected.id,
            prior: selected,
            scopeCurrent: current,
          );
          if (!mounted || !current()) return;
          if (fresh.closed) _adopt(fresh, epoch);
        } catch (_) {}
        if (mounted && scope()) {
          showMessage(context, l10n.pollClosedNow, isError: true);
        }
      } else {
        final refused =
            error is ApiException &&
            error.status >= 400 &&
            error.status < 500 &&
            !const [403, 404, 408, 409, 425, 429].contains(error.status);
        if (!refused) {
          setState(() {
            _needsReview = true;
            _changing = false;
            _selection.clear();
          });
        }
        showMessage(
          context,
          refused ? describeError(error) : l10n.pollReviewRequired,
          isError: true,
        );
      }
    } finally {
      if (mounted &&
          _ownerCurrent &&
          generation == _generation &&
          _services.api.credentialEpoch == epoch &&
          widget.postId == postId &&
          widget.poll.id == selected.id) {
        setState(() {
          if (!scope()) _needsReview = true;
          _busy = false;
          _attempted = false;
        });
        _scheduleDeadline();
      }
    }
  }

  void _adopt(Poll updated, int epoch) {
    if (!_ownerCurrent ||
        _services.api.credentialEpoch != epoch ||
        !updated.confirmed) {
      return;
    }
    setState(() {
      _poll = updated;
      _projectionEpoch = epoch;
      _needsReview = updated.isClosed && !updated.closed;
      _closedKnown = _needsReview;
      _changing = false;
      _selection.clear();
    });
    widget.onChanged?.call(updated);
  }

  Future<void> _review() async {
    if (!_ownerCurrent ||
        !_services.session.isValidated ||
        _busy ||
        !Poll.validId(widget.postId) ||
        !Poll.validId(widget.poll.id)) {
      return;
    }
    final epoch = _services.api.credentialEpoch,
        postId = widget.postId,
        pollId = widget.poll.id,
        generation = ++_generation;
    final prior = _projectionCurrent ? _poll : null;
    bool current() =>
        _ownerCurrent &&
        _services.session.isValidated &&
        _services.api.credentialEpoch == epoch &&
        generation == _generation &&
        widget.postId == postId &&
        widget.poll.id == pollId;
    setState(() {
      _busy = true;
      _attempted = false;
    });
    try {
      final fresh = await _services.posts.readPollExact(
        postId,
        pollId,
        prior: prior,
        scopeCurrent: current,
      );
      if (!mounted || !current()) return;
      if (_closedKnown && !fresh.closed) {
        showMessage(context, L10n.of(context).pollClosedRefresh, isError: true);
        return;
      }
      _adopt(fresh, epoch);
    } catch (_) {
      if (mounted && current()) {
        showMessage(
          context,
          L10n.of(context).pollReviewRequired,
          isError: true,
        );
      }
    } finally {
      if (mounted &&
          _ownerCurrent &&
          generation == _generation &&
          _services.api.credentialEpoch == epoch &&
          widget.postId == postId &&
          widget.poll.id == pollId) {
        setState(() {
          if (!current()) _needsReview = true;
          _busy = false;
        });
        _scheduleDeadline();
      }
    }
  }

  void _startChanging() {
    if (_actionsDisabled ||
        !_poll.canVote ||
        _poll.isClosed ||
        !_poll.viewerHasVoted) {
      return;
    }
    setState(() {
      _changing = true;
      _selection
        ..clear()
        ..addAll(_poll.viewerOptionIds);
    });
  }

  @override
  Widget build(BuildContext context) {
    if (!_ownerCurrent) return const SizedBox.shrink();
    final colors = context.colors;
    final l10n = L10n.of(context);
    if (!_projectionCurrent ||
        _needsReview ||
        (_poll.isClosed && !_poll.closed)) {
      return Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(_closedKnown ? l10n.pollClosedRefresh : l10n.pollReviewRequired),
          TextButton.icon(
            key: const Key('poll-review-refresh'),
            onPressed:
                _busy ||
                    !_services.session.isValidated ||
                    !Poll.validId(widget.postId) ||
                    !Poll.validId(widget.poll.id)
                ? null
                : _review,
            icon: const Icon(Icons.refresh),
            label: Text(l10n.pollRefreshCurrent),
          ),
          if (_busy) const LinearProgressIndicator(minHeight: 2),
        ],
      );
    }
    final poll = _poll;
    final question = poll.question?.trim() ?? '';

    final footer = [
      l10n.pollVotes(poll.totalVotes),
      if (poll.multipleChoice) l10n.pollMultipleChoice,
      if (poll.closed && poll.resultsVisible)
        l10n.pollFinalResult
      else if (poll.closesAt != null)
        l10n.pollClosesAt(dateTimeOf(context, poll.closesAt!))
      else
        l10n.pollOpen,
    ].join(' · ');

    return Semantics(
      container: true,
      label: question.isEmpty
          ? l10n.pollSemantics
          : '${l10n.pollSemantics}: $question',
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (question.isNotEmpty) ...[
            Text(
              question,
              style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 15),
            ),
            const SizedBox(height: Space.x8),
          ],
          if (_choosing) ..._ballot(context) else ..._results(context),
          const SizedBox(height: Space.x4),
          Text(
            footer,
            style: TextStyle(color: colors.textSubtle, fontSize: 12),
          ),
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
          child: Text(
            l10n.pollChooseMany,
            style: TextStyle(color: colors.textMuted, fontSize: 12),
          ),
        ),
      for (final option in poll.options)
        Padding(
          padding: const EdgeInsetsDirectional.only(bottom: Space.x6),
          child: poll.multipleChoice
              ? Material(
                  color: Colors.transparent,
                  shape: RoundedRectangleBorder(
                    side: BorderSide(
                      color: _selection.contains(option.id)
                          ? colors.accent
                          : colors.borderStrong,
                    ),
                    borderRadius: BorderRadius.circular(Radii.md),
                  ),
                  clipBehavior: Clip.antiAlias,
                  child: CheckboxListTile(
                    key: Key('poll-option-${option.id}'),
                    value: _selection.contains(option.id),
                    onChanged: _actionsDisabled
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
                    contentPadding: const EdgeInsetsDirectional.only(
                      start: Space.x4,
                      end: Space.x12,
                    ),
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
                    onPressed: _actionsDisabled
                        ? null
                        : () => _vote([option.id]),
                    style: OutlinedButton.styleFrom(
                      alignment: AlignmentDirectional.centerStart,
                      minimumSize: const Size.fromHeight(48),
                      side: BorderSide(
                        color: poll.viewerOptionIds.contains(option.id)
                            ? colors.accent
                            : colors.borderStrong,
                      ),
                    ),
                    child: Row(
                      children: [
                        if (poll.viewerOptionIds.contains(option.id)) ...[
                          Icon(
                            Icons.check_circle,
                            size: 16,
                            color: colors.accent,
                          ),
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
              onPressed:
                  _actionsDisabled ||
                      _selection.isEmpty ||
                      _selection.length > 12
                  ? null
                  : () => _vote(_selection.toList()),
              style: FilledButton.styleFrom(minimumSize: const Size(88, 48)),
              child: Text(l10n.pollVote),
            ),
          if (_changing)
            TextButton(
              onPressed: _actionsDisabled
                  ? null
                  : () => setState(() => _changing = false),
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
          votes: poll.resultsVisible ? option.voteCount : null,
          fraction:
              !poll.resultsVisible || total == 0 || option.voteCount == null
              ? 0
              : option.voteCount! / total,
          chosen: poll.viewerOptionIds.contains(option.id),
        ),
      if (poll.canVote && !poll.isClosed && poll.viewerHasVoted)
        Wrap(
          spacing: Space.x8,
          children: [
            TextButton.icon(
              key: const Key('poll-change'),
              onPressed: _actionsDisabled ? null : _startChanging,
              icon: const Icon(Icons.edit_outlined, size: 16),
              label: Text(l10n.pollChangeVote),
              style: TextButton.styleFrom(minimumSize: const Size(48, 48)),
            ),
            TextButton.icon(
              key: const Key('poll-withdraw'),
              onPressed: _actionsDisabled ? null : _withdraw,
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
  const _ResultRow({
    required this.label,
    required this.votes,
    required this.fraction,
    required this.chosen,
  });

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
                      style: TextStyle(
                        fontSize: 14,
                        fontWeight: chosen ? FontWeight.w600 : FontWeight.w400,
                      ),
                    ),
                  ),
                  if (count != null)
                    Text(
                      '$percent%',
                      style: TextStyle(color: colors.textMuted, fontSize: 13),
                    ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}
