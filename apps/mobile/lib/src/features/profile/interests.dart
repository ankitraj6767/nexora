import 'dart:async';

import 'package:flutter/material.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/interest.dart';
import '../../services/services.dart';
import '../../services/session_controller.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/catalog_labels.dart';
import '../../widgets/states.dart';

/// Interests: the topics that feed the home ranking's interest signal.
///
/// `GET /interests` is the vocabulary (keys only — labels are localised here), `GET /users/me/interests`
/// the caller's choices, and `PUT /users/me/interests` replaces them wholesale. Choices are private: nobody
/// else can read them. The picker disables itself at the server's cap rather than being refused.

/// The vocabulary and the caller's current choices, loaded together.
class InterestsData {
  const InterestsData({
    required this.topics,
    required this.chosen,
    required this.maxInterests,
  });

  final List<InterestTopic> topics;
  final Set<String> chosen;
  final int maxInterests;

  /// Both native reads are required. A failed private choice read is not
  /// evidence of an empty first-time account or permission to replace it.
  static Future<InterestsData> loadExact(
    Services services,
    String owner,
    bool Function() current,
  ) async {
    if (!current()) throw const FormatException('Interest scope unavailable');
    final topics = await services.profiles.interestVocabularyExact(owner);
    if (!current()) throw const FormatException('Interest scope unavailable');
    final mine = await services.profiles.myInterestsExact(owner, topics);
    if (!current()) throw const FormatException('Interest scope unavailable');
    return InterestsData(
      topics: topics,
      chosen: mine.keys,
      maxInterests: mine.maxInterests,
    );
  }

  bool sameChoiceBaseline(InterestsData fresh, Set<String> requested) {
    if (maxInterests != fresh.maxInterests ||
        !_setEquals(chosen, fresh.chosen)) {
      return false;
    }
    final before = {for (final topic in topics) topic.key: topic},
        after = {for (final topic in fresh.topics) topic.key: topic};
    return {...chosen, ...requested}.every(
      (key) =>
          before[key] != null &&
          after[key] != null &&
          before[key]!.id == after[key]!.id &&
          before[key]!.category == after[key]!.category,
    );
  }
}

/// Chips, grouped by the server's categories in its display order. Controlled: the parent owns [selected].
class InterestPicker extends StatelessWidget {
  const InterestPicker({
    super.key,
    required this.topics,
    required this.selected,
    required this.maxInterests,
    required this.onToggle,
    this.enabled = true,
  });

  final List<InterestTopic> topics;
  final Set<String> selected;
  final int maxInterests;
  final ValueChanged<String> onToggle;
  final bool enabled;

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final groups = <String, List<InterestTopic>>{};
    for (final topic in topics) {
      groups.putIfAbsent(topic.category, () => []).add(topic);
    }
    final full = selected.length >= maxInterests;

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Semantics(
          liveRegion: true,
          child: Text(
            l10n.interestsCount(selected.length, maxInterests),
            style: TextStyle(
              color: full ? colors.warning : colors.textMuted,
              fontSize: 12,
            ),
          ),
        ),
        for (final entry in groups.entries) ...[
          Padding(
            padding: const EdgeInsetsDirectional.only(
              top: Space.x16,
              bottom: Space.x8,
            ),
            child: Semantics(
              header: true,
              child: Text(
                interestCategoryLabel(l10n, entry.key),
                style: const TextStyle(fontWeight: FontWeight.w600),
              ),
            ),
          ),
          Wrap(
            spacing: Space.x8,
            runSpacing: Space.x8,
            children: [
              for (final topic in entry.value)
                FilterChip(
                  key: Key('interest-${topic.key}'),
                  label: Text(interestLabel(l10n, topic.key)),
                  selected: selected.contains(topic.key),
                  materialTapTargetSize: MaterialTapTargetSize.padded,
                  tooltip: topic.hashtags.isEmpty
                      ? null
                      : topic.hashtags.take(4).map((tag) => '#$tag').join(' '),
                  onSelected:
                      !enabled || (full && !selected.contains(topic.key))
                      ? null
                      : (_) => onToggle(topic.key),
                ),
            ],
          ),
        ],
      ],
    );
  }
}

/// Current-owner shared interests editor. Settings and onboarding share the
/// same exact native receipt, but onboarding only advances from a genuine
/// current choice or explicit Skip, not an unavailable/malformed result.
class OnboardingInterestsStep extends StatelessWidget {
  const OnboardingInterestsStep({
    super.key,
    required this.onNext,
    required this.skip,
    this.active = true,
    this.scopeCurrent,
    this.onAttempting,
  });
  final VoidCallback onNext;
  final Widget skip;
  final bool active;
  final bool Function()? scopeCurrent;
  final ValueChanged<bool>? onAttempting;

  @override
  Widget build(BuildContext context) => _InterestEditor(
    onboarding: true,
    active: active,
    scopeCurrent: scopeCurrent,
    onAttempting: onAttempting,
    onConfirmed: onNext,
    skip: skip,
  );
}

/// /settings/interests preserves the same exact current private choice scope.
class InterestsScreen extends StatelessWidget {
  const InterestsScreen({super.key});
  @override
  Widget build(BuildContext context) => const _InterestEditor();
}

class _InterestEditor extends StatefulWidget {
  const _InterestEditor({
    this.onboarding = false,
    this.active = true,
    this.scopeCurrent,
    this.onAttempting,
    this.onConfirmed,
    this.skip,
  });
  final bool onboarding, active;
  final bool Function()? scopeCurrent;
  final ValueChanged<bool>? onAttempting;
  final VoidCallback? onConfirmed;
  final Widget? skip;
  @override
  State<_InterestEditor> createState() => _InterestEditorState();
}

class _InterestEditorState extends State<_InterestEditor> {
  InterestsData? _data;
  Object? _error;
  String? _review;
  final Set<String> _selected = {};
  bool _loading = false, _saving = false, _attempted = false, _retired = false;
  late final Services _services;
  late final String? _owner;
  late final int _session;
  late int _epoch;
  int _generation = 0;
  StreamSubscription<void>? _credentials;

  String? get _actor =>
      _services.api.hasSession &&
          _services.session.isValidated &&
          _services.session.status == AuthStatus.signedIn
      ? _services.session.profileCacheOwner
      : null;
  bool get _owns =>
      mounted &&
      !_retired &&
      _owner != null &&
      _actor == _owner &&
      _session == _services.api.sessionGeneration &&
      _epoch == _services.api.credentialEpoch;
  bool get _active =>
      _owns && widget.active && (widget.scopeCurrent?.call() ?? true);
  bool _current(int generation) => _active && _generation == generation;
  bool get _editable =>
      _active &&
      !_loading &&
      !_saving &&
      _error == null &&
      _review == null &&
      _data != null;
  bool get _dirty => _data != null && !_setEquals(_selected, _data!.chosen);
  bool get _canSubmit =>
      _editable &&
      (_dirty
          ? _selected.length <= _data!.maxInterests
          : widget.onboarding && _selected.isNotEmpty);

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _owner = _actor;
    _session = _services.api.sessionGeneration;
    _epoch = _services.api.credentialEpoch;
    _services.session.addListener(_sync);
    _credentials = _services.api.credentialEpochChanges.listen((_) => _sync());
    if (_active) _load();
  }

  @override
  void didUpdateWidget(_InterestEditor oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.active && !widget.active) {
      _reset();
    } else if (!oldWidget.active && widget.active && _active) {
      _load();
    }
  }

  void _reset() {
    final pending = _attempted && _saving;
    _generation++;
    _data = null;
    _selected.clear();
    _loading = _saving = _attempted = false;
    _error = _review = null;
    if (pending) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted && !(_attempted && _saving)) {
          widget.onAttempting?.call(false);
        }
      });
    }
  }

  void _sync() {
    if (!mounted || _retired) return;
    if (_actor != _owner || _session != _services.api.sessionGeneration) {
      setState(() {
        _retired = true;
        _reset();
      });
      return;
    }
    final epoch = _services.api.credentialEpoch;
    if (epoch != _epoch) {
      _epoch = epoch;
      setState(_reset);
      if (_active) _load();
    }
  }

  @override
  void dispose() {
    _services.session.removeListener(_sync);
    _credentials?.cancel();
    super.dispose();
  }

  void _adopt(InterestsData data) {
    _data = data;
    _selected
      ..clear()
      ..addAll(data.chosen);
  }

  Future<void> _load() async {
    if (!_active || _saving) return;
    setState(() {
      _reset();
      _loading = true;
    });
    final generation = _generation;
    try {
      final data = await InterestsData.loadExact(
        _services,
        _owner!,
        () => _current(generation),
      );
      if (!_current(generation)) return;
      setState(() {
        _adopt(data);
        _loading = false;
      });
    } catch (error) {
      if (!_current(generation)) return;
      setState(() {
        _error = error;
        _loading = false;
      });
    }
  }

  void _toggle(String key, int generation) {
    final data = _data;
    if (!_current(generation) ||
        !_editable ||
        data == null ||
        !data.topics.any((topic) => topic.key == key)) {
      return;
    }
    setState(() {
      if (!_selected.remove(key) && _selected.length < data.maxInterests) {
        _selected.add(key);
      }
    });
  }

  Future<void> _save() async {
    final data = _data;
    if (!_canSubmit || data == null) return;
    final desired = Set<String>.unmodifiable(_selected),
        generation = ++_generation,
        l = L10n.of(context);
    setState(() {
      _saving = true;
      _attempted = false;
    });
    try {
      final fresh = await InterestsData.loadExact(
        _services,
        _owner!,
        () => _current(generation),
      );
      if (!_current(generation)) return;
      if (!data.sameChoiceBaseline(fresh, desired)) {
        setState(() {
          _adopt(fresh);
          _review = l.interestsReviewChanged;
        });
        return;
      }
      InterestsData receipt = fresh;
      if (!_setEquals(desired, fresh.chosen)) {
        _attempted = true;
        widget.onAttempting?.call(true);
        final actual = await _services.profiles.replaceInterestsExact(
          _owner,
          fresh.topics,
          desired,
          fresh.maxInterests,
        );
        if (!_current(generation)) return;
        receipt = InterestsData(
          topics: fresh.topics,
          chosen: actual.keys,
          maxInterests: actual.maxInterests,
        );
      }
      if (!_current(generation)) return;
      setState(() => _adopt(receipt));
      if (!_setEquals(desired, receipt.chosen)) {
        // Native source isn't exposed. A retained choice may be derived; the
        // requested removal is not confirmed and must not silently complete.
        setState(() => _review = l.interestsReviewRetained);
        return;
      }
      if (_attempted) widget.onAttempting?.call(false);
      setState(() => _saving = false);
      if (!_current(generation)) return;
      if (widget.onboarding) {
        widget.onConfirmed?.call();
      } else if (mounted) {
        showMessage(context, l.interestsSaved);
      }
    } catch (_) {
      if (!_current(generation)) return;
      setState(
        () => _review = _attempted
            ? l.interestsReviewUnknown
            : l.interestsReviewChanged,
      );
    } finally {
      if (_current(generation)) {
        if (_attempted) widget.onAttempting?.call(false);
        setState(() => _saving = false);
      }
    }
  }

  Widget _content(BuildContext context, L10n l, bool onboarding) {
    final data = _data, generation = _generation, colors = context.colors;
    if (!_owns) {
      return EmptyStateView(
        title: l.editProfileScopeUnavailable,
        message: l.editProfileScopeUnavailableBody,
      );
    }
    if (_review != null) {
      return EmptyStateView(
        title: l.stateErrorTitle,
        message: _review!,
        action: OutlinedButton(
          onPressed: _saving ? null : _load,
          child: Text(l.interestsReviewCurrent),
        ),
      );
    }
    if (_error != null) return ErrorStateView(error: _error!, onRetry: _load);
    if (_loading || data == null) return const LoadingState();
    if (data.topics.isEmpty) {
      final empty = EmptyStateView(
        title: l.interestsEmptyTitle,
        message: l.interestsEmptyBody,
        icon: Icons.interests_outlined,
      );
      return onboarding
          ? empty
          : RefreshIndicator(
              onRefresh: _load,
              child: ListView(
                physics: const AlwaysScrollableScrollPhysics(),
                children: [empty],
              ),
            );
    }
    final picker = InterestPicker(
      topics: data.topics,
      selected: _selected,
      maxInterests: data.maxInterests,
      enabled: _editable,
      onToggle: (key) => _toggle(key, generation),
    );
    if (onboarding) {
      return SingleChildScrollView(
        padding: const EdgeInsetsDirectional.fromSTEB(
          Space.x24,
          Space.x16,
          Space.x24,
          Space.x16,
        ),
        child: picker,
      );
    }
    return RefreshIndicator(
      onRefresh: _saving ? () async {} : _load,
      child: ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        padding: const EdgeInsetsDirectional.all(Space.x16),
        children: [
          Text(
            l.interestsExplainer,
            style: TextStyle(color: colors.textMuted, height: 1.45),
          ),
          const SizedBox(height: Space.x12),
          picker,
          if (_selected.isNotEmpty) ...[
            const SizedBox(height: Space.x16),
            Align(
              alignment: AlignmentDirectional.centerStart,
              child: TextButton(
                key: const Key('interests-clear'),
                onPressed: _editable ? () => setState(_selected.clear) : null,
                style: TextButton.styleFrom(minimumSize: const Size(48, 48)),
                child: Text(l.interestsClear),
              ),
            ),
          ],
        ],
      ),
    );
  }

  Widget _button(L10n l, bool onboarding) => FilledButton(
    key: Key(onboarding ? 'interests-next' : 'interests-save'),
    onPressed: _canSubmit ? _save : null,
    style: FilledButton.styleFrom(
      minimumSize: onboarding ? const Size.fromHeight(48) : const Size(64, 40),
    ),
    child: _saving
        ? const SizedBox(
            width: 18,
            height: 18,
            child: CircularProgressIndicator(strokeWidth: 2),
          )
        : Text(onboarding ? l.actionNext : l.actionSave),
  );

  @override
  Widget build(BuildContext context) {
    final l = L10n.of(context), colors = context.colors;
    if (widget.onboarding) {
      if (!widget.active) return const SizedBox.shrink();
      return Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Padding(
            padding: const EdgeInsetsDirectional.fromSTEB(
              Space.x24,
              Space.x16,
              Space.x24,
              0,
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  l.onboardingInterestsTitle,
                  style: Theme.of(context).textTheme.titleLarge,
                ),
                const SizedBox(height: Space.x8),
                Text(
                  l.onboardingInterestsBody,
                  style: TextStyle(color: colors.textMuted, height: 1.45),
                ),
              ],
            ),
          ),
          Expanded(child: _content(context, l, true)),
          SafeArea(
            top: false,
            child: Padding(
              padding: const EdgeInsetsDirectional.fromSTEB(
                Space.x24,
                Space.x8,
                Space.x24,
                Space.x16,
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  _button(l, true),
                  if (widget.skip != null) widget.skip!,
                ],
              ),
            ),
          ),
        ],
      );
    }
    return Scaffold(
      appBar: AppBar(
        title: Text(l.interestsTitle),
        actions: [
          Padding(
            padding: const EdgeInsetsDirectional.all(Space.x8),
            child: _button(l, false),
          ),
        ],
      ),
      body: _content(context, l, false),
    );
  }
}

bool _setEquals(Set<String> a, Set<String> b) =>
    a.length == b.length && a.containsAll(b);
