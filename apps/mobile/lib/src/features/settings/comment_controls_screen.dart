import 'dart:async';

import 'package:flutter/material.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/comment_controls.dart';
import '../../services/services.dart';
import '../../services/session_controller.dart';
import '../../theme/tokens.dart';
import '../../widgets/states.dart';

typedef _Scope = ({String actor, int session, int epoch});

class _Phrase {
  _Phrase(this.value);
  String value;
}

/// An explicit, sparse edit of the account's own current comment controls.
class CommentControlsScreen extends StatefulWidget {
  const CommentControlsScreen({super.key});

  @override
  State<CommentControlsScreen> createState() => _CommentControlsScreenState();
}

class _CommentControlsScreenState extends State<CommentControlsScreen> {
  late final Services _services;
  late final _Scope? _initialScope;
  _Scope? _scope;
  StreamSubscription<void>? _changes;
  CommentControls? _baseline;
  String? _who, _hold;
  List<_Phrase> _phrases = [];
  bool _busy = false, _review = false, _retired = false;
  String? _notice;
  int _generation = 0, _formVersion = 0;

  _Scope? get _readScope {
    final session = _services.session;
    final actor = session.profileCacheOwner;
    return session.status == AuthStatus.signedIn &&
            session.isValidated &&
            actor != null &&
            _services.api.hasSession
        ? (
            actor: actor,
            session: _services.api.sessionGeneration,
            epoch: _services.api.credentialEpoch,
          )
        : null;
  }

  bool get _ownerCurrent => !_retired && _scope != null && _scope == _readScope;
  bool get _routeCurrent => mounted && ModalRoute.isCurrentOf(context) == true;
  bool _current(_Scope scope, int generation) =>
      mounted && _ownerCurrent && _scope == scope && generation == _generation;
  bool get _editable =>
      _ownerCurrent && !_busy && !_review && _baseline != null;

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _initialScope = _scope = _readScope;
    _services.session.addListener(_scopeChanged);
    _changes = _services.api.credentialEpochChanges.listen(
      (_) => _scopeChanged(),
    );
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) unawaited(_load());
    });
  }

  @override
  void dispose() {
    _services.session.removeListener(_scopeChanged);
    unawaited(_changes?.cancel());
    super.dispose();
  }

  void _scopeChanged() {
    if (!mounted || _retired) return;
    final next = _readScope;
    if (next == _scope) return;
    ++_generation;
    setState(() {
      _scope = next;
      _busy = false;
      _review = true;
      _notice = null;
      if (next != null &&
          (next.actor != _initialScope?.actor ||
              next.session != _initialScope?.session)) {
        _retired = true;
        _baseline = null;
        _who = _hold = null;
        _phrases = [];
      }
    });
  }

  CommentControls? get _draft => _who == null || _hold == null
      ? null
      : CommentControls(
          whoCanComment: _who!,
          holdForReviewFrom: _hold!,
          blockedKeywords: CommentControls.requestedKeywords(
            _phrases.map((row) => row.value),
          ),
        );

  Map<String, Object> get _dirty {
    final baseline = _baseline;
    final draft = _draft;
    return baseline == null || draft == null ? {} : draft.changesFrom(baseline);
  }

  void _adopt(
    CommentControls receipt, {
    Map<String, Object> retain = const {},
  }) {
    _baseline = receipt;
    _who = retain['whoCanComment'] as String? ?? receipt.whoCanComment;
    _hold = retain['holdForReviewFrom'] as String? ?? receipt.holdForReviewFrom;
    _phrases = [
      for (final word
          in (retain['blockedKeywords'] as List<String>? ??
              receipt.blockedKeywords))
        _Phrase(word),
    ];
    _formVersion++;
  }

  Future<void> _load() async {
    final scope = _scope;
    if (!_ownerCurrent || !_routeCurrent || scope == null || _busy) return;
    final generation = ++_generation;
    final draft = _dirty;
    setState(() {
      _busy = true;
      _notice = null;
    });
    try {
      final receipt = await _services.comments.controlsExact();
      if (!_current(scope, generation)) return;
      setState(() {
        if (!_routeCurrent) {
          _review = true;
          return;
        }
        final remaining = {
          for (final entry in draft.entries)
            if (!receipt.matches({entry.key: entry.value}))
              entry.key: entry.value,
        };
        _adopt(receipt, retain: remaining);
        _review = false;
        _notice = remaining.isNotEmpty ? 'differs' : null;
      });
    } catch (_) {
      if (_current(scope, generation)) {
        setState(() {
          _review = true;
          _notice = 'unavailable';
        });
      }
    } finally {
      if (_current(scope, generation)) setState(() => _busy = false);
    }
  }

  Future<void> _save() async {
    if (!_editable || !_routeCurrent) return;
    final scope = _scope!;
    final before = _baseline!;
    final changed = _dirty;
    if (changed.isEmpty ||
        _draft!.blockedKeywords.length > CommentControls.maxKeywords) {
      return;
    }
    final selectedBefore = {
      for (final key in changed.keys) key: before.fields[key]!,
    };
    final generation = ++_generation;
    setState(() {
      _busy = true;
      _notice = null;
    });
    try {
      final fresh = await _services.comments.controlsExact();
      if (!_current(scope, generation)) return;
      if (!_routeCurrent) {
        setState(() => _review = true);
        return;
      }
      if (!fresh.matches(selectedBefore)) {
        setState(() {
          final remaining = {
            for (final entry in changed.entries)
              if (!fresh.matches({entry.key: entry.value}))
                entry.key: entry.value,
          };
          _adopt(fresh, retain: remaining);
          _notice = remaining.isEmpty ? null : 'differs';
        });
        return;
      }
      // Preserve the latest exact unselected fields, not stale values from
      // the original load, even if the upcoming write cannot be confirmed.
      setState(() => _adopt(fresh, retain: changed));
      final receipt = await _services.comments.updateControlsExact(changed);
      if (!_current(scope, generation)) return;
      if (!_routeCurrent || !receipt.matches(changed)) {
        setState(() {
          _review = true;
          _notice = 'unconfirmed';
        });
        return;
      }
      setState(() {
        _adopt(receipt);
        _review = false;
        _notice = 'saved';
      });
    } catch (_) {
      if (_current(scope, generation)) {
        setState(() {
          _review = true;
          _notice = 'unconfirmed';
        });
      }
    } finally {
      if (_current(scope, generation)) setState(() => _busy = false);
    }
  }

  String _level(L10n l, String value) => switch (value) {
    'EVERYONE' => l.privacyScreenValueEveryone,
    'FOLLOWERS' => l.privacyScreenValueFollowers,
    'FRIENDS' => l.privacyScreenValueFriends,
    'FRIENDS_OF_FRIENDS' => l.privacyScreenValueFriendsOfFriends,
    'CLOSE_FRIENDS' => l.privacyScreenValueCloseFriends,
    _ => l.privacyScreenValueNoOne,
  };
  String _reviewLabel(L10n l, String value) => switch (value) {
    'EVERYONE' => l.commentControlsExistingNoHold,
    'FOLLOWERS' => l.commentControlsOutsideFollowers,
    'FRIENDS' => l.commentControlsOutsideFriends,
    'FRIENDS_OF_FRIENDS' => l.commentControlsOutsideExtended,
    'CLOSE_FRIENDS' => l.commentControlsOutsideClose,
    _ => l.commentControlsNoHold,
  };

  @override
  Widget build(BuildContext context) {
    final l = L10n.of(context);
    final current = _ownerCurrent ? _baseline : null;
    final editable = _editable;
    final changed = _dirty;
    final tooMany =
        (_draft?.blockedKeywords.length ?? 0) > CommentControls.maxKeywords;
    final notice = switch (_notice) {
      'differs' => l.commentControlsChanged,
      'unconfirmed' => l.commentControlsUnconfirmed,
      'saved' => l.commentControlsSaved,
      'unavailable' => l.commentControlsUnavailable,
      _ => _review ? l.commentControlsUnconfirmed : null,
    };
    return Scaffold(
      appBar: AppBar(title: Text(l.commentControlsTitle)),
      body: !_ownerCurrent
          ? EmptyStateView(
              title: l.commentControlsTitle,
              message: l.commentControlsUnavailable,
            )
          : current == null
          ? _busy
                ? const LoadingState()
                : EmptyStateView(
                    title: l.commentControlsTitle,
                    message: l.commentControlsUnavailable,
                    action: TextButton(
                      onPressed: _load,
                      child: Text(l.actionRetry),
                    ),
                  )
          : ListView(
              padding: const EdgeInsets.all(Space.x16),
              children: [
                Text(l.commentControlsScope),
                const SizedBox(height: Space.x12),
                if (_busy) const LinearProgressIndicator(),
                if (notice != null) ...[
                  Text(notice, key: const Key('comment-controls-notice')),
                  const SizedBox(height: Space.x8),
                ],
                if (_review)
                  OutlinedButton(
                    key: const Key('comment-controls-check'),
                    onPressed: _busy ? null : _load,
                    child: Text(l.commentControlsCheck),
                  ),
                if (changed.isNotEmpty) ...[
                  Text(l.commentControlsCurrent),
                  if (changed.containsKey('whoCanComment'))
                    Text(_level(l, current.whoCanComment)),
                  if (changed.containsKey('holdForReviewFrom'))
                    Text(_reviewLabel(l, current.holdForReviewFrom)),
                  if (changed.containsKey('blockedKeywords'))
                    ...current.blockedKeywords.map(Text.new),
                  if (changed.containsKey('blockedKeywords') &&
                      current.blockedKeywords.isEmpty)
                    Text(l.commentControlsNoKeywords),
                  TextButton(
                    key: const Key('comment-controls-discard'),
                    onPressed: editable
                        ? () => setState(() {
                            _adopt(current);
                            _notice = null;
                          })
                        : null,
                    child: Text(l.commentControlsDiscard),
                  ),
                ],
                DropdownButtonFormField<String>(
                  key: ValueKey('comment-controls-who-$_formVersion'),
                  initialValue: _who,
                  decoration: InputDecoration(
                    labelText: l.privacyScreenWhoCanComment,
                  ),
                  isExpanded: true,
                  itemHeight: null,
                  items: [
                    for (final level in CommentControls.levels)
                      DropdownMenuItem(
                        value: level,
                        child: Text(_level(l, level)),
                      ),
                  ],
                  onChanged: editable
                      ? (value) => setState(() {
                          _who = value;
                          _notice = null;
                        })
                      : null,
                ),
                const SizedBox(height: Space.x16),
                DropdownButtonFormField<String>(
                  key: ValueKey('comment-controls-hold-$_formVersion'),
                  initialValue: _hold,
                  decoration: InputDecoration(
                    labelText: l.commentControlsReview,
                  ),
                  isExpanded: true,
                  itemHeight: null,
                  items: [
                    for (final level in const [
                      'NO_ONE',
                      'FOLLOWERS',
                      'FRIENDS',
                      'FRIENDS_OF_FRIENDS',
                      'CLOSE_FRIENDS',
                    ])
                      DropdownMenuItem(
                        value: level,
                        child: Text(_reviewLabel(l, level)),
                      ),
                    if (_hold == 'EVERYONE')
                      DropdownMenuItem(
                        value: 'EVERYONE',
                        child: Text(_reviewLabel(l, 'EVERYONE')),
                      ),
                  ],
                  onChanged: editable
                      ? (value) => setState(() {
                          _hold = value;
                          _notice = null;
                          _formVersion++;
                        })
                      : null,
                ),
                Text(l.commentControlsReviewHint),
                const SizedBox(height: Space.x16),
                Text(l.commentControlsKeywords),
                Text(l.commentControlsKeywordHint),
                if (tooMany) Text(l.commentControlsLimit),
                for (final row in _phrases)
                  Row(
                    key: ObjectKey(row),
                    children: [
                      Expanded(
                        child: TextFormField(
                          initialValue: row.value,
                          enabled: editable,
                          minLines: 1,
                          maxLines: 3,
                          decoration: InputDecoration(
                            labelText: l.commentControlsPhrase,
                          ),
                          onChanged: (value) => setState(() {
                            row.value = value;
                            _notice = null;
                          }),
                        ),
                      ),
                      IconButton(
                        tooltip: l.actionRemove,
                        onPressed: editable
                            ? () => setState(() {
                                _phrases.remove(row);
                                _notice = null;
                              })
                            : null,
                        icon: const Icon(Icons.remove_circle_outline),
                      ),
                    ],
                  ),
                OutlinedButton(
                  key: const Key('comment-controls-add'),
                  onPressed:
                      editable && _phrases.length < CommentControls.maxKeywords
                      ? () => setState(() => _phrases.add(_Phrase('')))
                      : null,
                  child: Text(l.commentControlsAddPhrase),
                ),
                const SizedBox(height: Space.x16),
                FilledButton(
                  key: const Key('comment-controls-save'),
                  onPressed: editable && changed.isNotEmpty && !tooMany
                      ? _save
                      : null,
                  child: Text(l.actionSave),
                ),
                const SizedBox(height: Space.x32),
              ],
            ),
    );
  }
}
