import 'dart:async';

import 'package:flutter/material.dart';

import '../../core/api_exception.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../models/safety.dart';
import '../../services/services.dart';
import '../../services/session_controller.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/l10n_format.dart';
import '../../widgets/states.dart';

/// Muted words — `GET/POST/DELETE /api/v1/graph/muted-keywords`.
///
/// A muted word collapses matching comments for the caller, keeps matching posts out of feeds and stops
/// matching notifications, depending on its scope. Matching (whole word, case- and accent-insensitive) is the
/// server's, so the list shows the stored form it returns — "Café" appears as the "cafe" it will match.
///
/// Not optimistic: the server normalises what was typed, and can refuse for the cap, so the row to draw is the
/// one it answers with. The cap and length limit are stated in the hint and enforced by showing the server's
/// refusal, not by a second client-side rule that could drift from it.
class MutedWordsScreen extends StatefulWidget {
  const MutedWordsScreen({super.key});

  /// `MutedKeywordMatcher.MAX_KEYWORDS` / `MAX_KEYWORD_LENGTH`, for the copy only.
  static const maxKeywords = 100;
  static const maxLength = 80;

  @override
  State<MutedWordsScreen> createState() => _MutedWordsScreenState();
}

typedef _MutedWordsScope = ({Services services, String actor, int epoch});

class _MutedWordsScreenState extends State<MutedWordsScreen> {
  final _input = TextEditingController();
  List<MutedKeyword> _keywords = const [];
  Object? _error;
  bool _loading = true;
  bool _reading = false;
  _MutedWordsScope? _readScope;
  bool _adding = false;
  int _draftRevision = 0;
  String? _fieldError;
  MuteScope _scope = MuteScope.all;

  /// Null is open-ended.
  int? _days;
  final _removing = <String>{};
  late final Services _services;
  _MutedWordsScope? _observedScope;
  StreamSubscription<void>? _credentials;
  int _readGeneration = 0;

  void _scopeChanged() {
    if (!mounted) return;
    final scope = _currentScope(_services);
    if (scope == _observedScope && _services.api.hasSession) return;
    _observedScope = scope;
    ++_readGeneration;
    setState(() {
      _keywords = const [];
      _loading = false;
      _reading = false;
      _adding = false;
      _removing.clear();
      _error = _unavailable;
      _fieldError = null;
      // While validation is pending the draft is not visible. A proven
      // same owner can recover it after an exact read; a different account cannot.
      if (!_services.api.hasSession ||
          (scope != null && _readScope?.actor != scope.actor)) {
        _input.clear();
        _readScope = null;
        _draftRevision++;
        _scope = MuteScope.all;
        _days = null;
      }
    });
  }

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _observedScope = _currentScope(_services);
    _services.session.addListener(_scopeChanged);
    _credentials = _services.api.credentialEpochChanges.listen((_) => _scopeChanged());
    _load();
  }

  @override
  void dispose() {
    _services.session.removeListener(_scopeChanged);
    _credentials?.cancel();
    _input.dispose();
    super.dispose();
  }

  static final _unavailable = StateError('Muted words could not be confirmed');

  _MutedWordsScope? _currentScope(Services services) {
    final actor = services.session.profileCacheOwner;
    if (actor == null || services.session.me?.userId != actor ||
        services.session.status != AuthStatus.signedIn ||
        !services.session.isValidated ||
        !services.api.hasSession) {
      return null;
    }
    return (services: services, actor: actor, epoch: services.api.credentialEpoch);
  }

  bool _canShowDraft(_MutedWordsScope? current) =>
      current != null &&
      _readScope?.actor == current.actor &&
      identical(_readScope?.services, current.services);

  bool _isExactRead(_MutedWordsScope? current) =>
      !_loading && _error == null && _readScope != null && _readScope == current;

  Future<void> _load() async {
    if (_reading || _adding || _removing.isNotEmpty) return;
    final services = NexoraScope.of(context);
    final scope = _currentScope(services);
    final generation = ++_readGeneration;
    _reading = true;
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final keywords = scope == null ? null : await services.social.mutedKeywords();
      if (!mounted || generation != _readGeneration) return;
      if (keywords == null || scope != _currentScope(NexoraScope.of(context))) {
        setState(() {
          _error = _unavailable;
          _loading = false;
        });
        return;
      }
      setState(() {
        if (!_canShowDraft(scope)) {
          _input.clear();
          _fieldError = null;
          _scope = MuteScope.all;
          _days = null;
          _draftRevision++;
        }
        _readScope = scope;
        _keywords = keywords;
        _loading = false;
      });
    } catch (error) {
      if (!mounted || generation != _readGeneration) return;
      final current = scope != null && scope == _currentScope(NexoraScope.of(context));
      setState(() {
        _error = current && error is ApiException && error.isNetwork ? error : _unavailable;
        _loading = false;
      });
    } finally {
      if (generation == _readGeneration) _reading = false;
    }
  }

  /// The server's field code in the reader's language, with its own sentence for anything unmapped.
  String _describe(L10n l10n, Object error) {
    if (error is ApiException) {
      switch (error.fieldCode('keyword')) {
        case 'REQUIRED':
          return l10n.mutedWordsErrorRequired;
        case 'TOO_LONG':
          return l10n.mutedWordsErrorTooLong(MutedWordsScreen.maxLength);
        case 'TOO_MANY':
          return l10n.mutedWordsErrorTooMany(MutedWordsScreen.maxKeywords);
      }
      return error.fieldMessage('keyword') ?? error.message;
    }
    return describeError(error);
  }

  void _textEdited(String _) {
    _draftRevision++;
    if (_fieldError != null) setState(() => _fieldError = null);
  }

  Future<void> _add() async {
    // Both the button and keyboard Done enter here. Claim the slot before any await.
    if (_adding || _removing.isNotEmpty || !_isExactRead(_currentScope(_services))) return;
    final l10n = L10n.of(context);
    final draftText = _input.text;
    final text = draftText.trim();
    if (text.isEmpty) {
      setState(() => _fieldError = l10n.mutedWordsErrorRequired);
      return;
    }
    final services = NexoraScope.of(context);
    final origin = _currentScope(services);
    final generation = _readGeneration;
    bool sameSession() => mounted && origin != null &&
        origin == _currentScope(services) && generation == _readGeneration;
    if (!sameSession()) return;

    final revision = _draftRevision;
    final scope = _scope;
    final days = _days;
    bool sameDraft() =>
        _draftRevision == revision &&
        _input.text == draftText &&
        _scope == scope &&
        _days == days;
    setState(() {
      _adding = true;
      _fieldError = null;
    });
    try {
      final muted = await services.social.muteKeyword(text, scope: scope, days: days);
      if (!mounted || !sameSession()) return;
      if (sameDraft()) _input.clear();
      setState(() {
        // Re-muting replaces server-side, so the list replaces too.
        _keywords = [muted, ..._keywords.where((k) => k.keyword != muted.keyword)];
      });
      showMessage(context, l10n.mutedWordsAdded(muted.keyword));
    } catch (error) {
      if (!mounted || !sameSession() || !sameDraft()) return;
      // An old failure must not be attached to a newer word, scope or duration.
      setState(() => _fieldError = _describe(l10n, error));
    } finally {
      if (sameSession()) setState(() => _adding = false);
    }
  }

  Future<void> _remove(MutedKeyword keyword) async {
    final scope = _currentScope(_services);
    final generation = _readGeneration;
    if (_adding || _removing.isNotEmpty || !_isExactRead(scope) || !_keywords.contains(keyword)) {
      return;
    }
    bool current() => mounted && scope != null && scope == _currentScope(_services) &&
        generation == _readGeneration && _readScope == scope;
    final l10n = L10n.of(context);
    setState(() => _removing.add(keyword.keyword));
    try {
      final confirmed = await _services.social.unmuteKeyword(keyword.keyword);
      if (!mounted || !current()) return;
      if (!confirmed) {
        // A missing exact receipt requires a deliberate fresh own list.
        setState(() => _error = _unavailable);
        return;
      }
      setState(() => _keywords = _keywords.where((k) => k.keyword != keyword.keyword).toList());
      showMessage(context, l10n.mutedWordsRemoved(keyword.keyword));
    } finally {
      if (current()) setState(() => _removing.remove(keyword.keyword));
    }
  }

  String _scopeLabel(L10n l10n, MuteScope scope) => switch (scope) {
        MuteScope.all => l10n.mutedWordsScopeAll,
        MuteScope.feed => l10n.mutedWordsScopeFeed,
        MuteScope.notifications => l10n.mutedWordsScopeNotifications,
      };

  String _durationLabel(L10n l10n, int? days) => switch (days) {
        null => l10n.mutedWordsForever,
        1 => l10n.mutedWordsDay,
        7 => l10n.mutedWordsWeek,
        _ => l10n.mutedWordsMonth,
      };

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final current = _currentScope(NexoraScope.of(context));
    final verified = _isExactRead(current);

    return Scaffold(
      appBar: AppBar(title: Text(l10n.mutedWordsTitle)),
      body: _loading
          ? const LoadingState()
          : !_canShowDraft(current)
              ? ErrorStateView(error: _error ?? _unavailable, onRetry: _load)
              : RefreshIndicator(
                  onRefresh: _load,
                  child: ListView(
                    padding: const EdgeInsets.all(Space.x16),
                    children: [
                      Text(
                        l10n.mutedWordsLead,
                        style: TextStyle(color: colors.textMuted, fontSize: 13, height: 1.45),
                      ),
                      const SizedBox(height: Space.x16),
                      TextField(
                        key: const Key('muted-words-input'),
                        controller: _input,
                        textInputAction: TextInputAction.done,
                        onSubmitted: (_) {
                          if (_isExactRead(_currentScope(NexoraScope.of(context)))) _add();
                        },
                        onChanged: _textEdited,
                        decoration: InputDecoration(
                          labelText: l10n.mutedWordsAddLabel,
                          hintText: l10n.mutedWordsAddPlaceholder,
                          helperText: l10n.mutedWordsAddHint(
                              MutedWordsScreen.maxKeywords, MutedWordsScreen.maxLength),
                          helperMaxLines: 3,
                          errorText: _fieldError,
                          errorMaxLines: 3,
                        ),
                      ),
                      const SizedBox(height: Space.x12),
                      DropdownButtonFormField<MuteScope>(
                        initialValue: _scope,
                        isExpanded: true,
                        decoration: InputDecoration(labelText: l10n.mutedWordsScopeLabel),
                        items: [
                          for (final scope in MuteScope.values)
                            DropdownMenuItem(value: scope, child: Text(_scopeLabel(l10n, scope))),
                        ],
                        onChanged: (value) => setState(() {
                          _scope = value ?? MuteScope.all;
                          _draftRevision++;
                          _fieldError = null;
                        }),
                      ),
                      const SizedBox(height: Space.x12),
                      DropdownButtonFormField<int?>(
                        initialValue: _days,
                        isExpanded: true,
                        decoration: InputDecoration(labelText: l10n.mutedWordsDurationLabel),
                        items: [
                          for (final days in const <int?>[null, 1, 7, 30])
                            DropdownMenuItem(value: days, child: Text(_durationLabel(l10n, days))),
                        ],
                        onChanged: (value) => setState(() {
                          _days = value;
                          _draftRevision++;
                          _fieldError = null;
                        }),
                      ),
                      const SizedBox(height: Space.x12),
                      Align(
                        alignment: AlignmentDirectional.centerEnd,
                        child: FilledButton(
                          key: const Key('muted-words-add'),
                          onPressed: _adding || _removing.isNotEmpty || !verified
                              ? null
                              : () {
                                  if (_isExactRead(_currentScope(NexoraScope.of(context)))) _add();
                                },
                          child: Text(_adding ? l10n.mutedWordsAdding : l10n.mutedWordsAdd),
                        ),
                      ),
                      const SizedBox(height: Space.x24),
                      if (!verified)
                        ErrorStateView(error: _error ?? _unavailable, onRetry: _load)
                      else if (_keywords.isEmpty)
                        EmptyStateView(
                          title: l10n.mutedWordsEmptyTitle,
                          message: l10n.mutedWordsEmptyBody,
                          icon: Icons.volume_off_outlined,
                        )
                      else ...[
                        Text(
                          l10n.mutedWordsCount(_keywords.length, MutedWordsScreen.maxKeywords),
                          style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 14),
                        ),
                        for (final keyword in _keywords)
                          ListTile(
                            key: Key('muted-${keyword.keyword}'),
                            contentPadding: EdgeInsets.zero,
                            title: Text(keyword.keyword,
                                style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 14)),
                            subtitle: Text(
                              '${_scopeLabel(l10n, keyword.scope)} · ${keyword.expiresAt == null ? l10n.mutedWordsUntilUnmuted : l10n.mutedWordsUntil(dateTimeOf(context, keyword.expiresAt!))}',
                              style: TextStyle(color: colors.textMuted, fontSize: 12),
                            ),
                            trailing: _removing.contains(keyword.keyword)
                                ? const SizedBox(
                                    width: 18,
                                    height: 18,
                                    child: CircularProgressIndicator(strokeWidth: 2))
                                : OutlinedButton(
                                    onPressed: _adding || _removing.isNotEmpty ? null : () {
                                      if (_isExactRead(_currentScope(NexoraScope.of(context)))) {
                                        _remove(keyword);
                                      }
                                    },
                                    style: OutlinedButton.styleFrom(
                                      minimumSize: const Size(0, 34),
                                      padding: const EdgeInsets.symmetric(horizontal: Space.x12),
                                      textStyle: const TextStyle(fontSize: 13),
                                    ),
                                    child: Semantics(
                                      label: l10n.mutedWordsRemoveLabel(keyword.keyword),
                                      excludeSemantics: true,
                                      child: Text(l10n.mutedWordsRemove),
                                    ),
                                  ),
                          ),
                      ],
                      const SizedBox(height: Space.x24),
                    ],
                  ),
                ),
    );
  }
}
