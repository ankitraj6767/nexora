import 'package:flutter/material.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/interest.dart';
import '../../services/services.dart';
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
  const InterestsData({required this.topics, required this.chosen, required this.maxInterests});

  final List<InterestTopic> topics;
  final Set<String> chosen;
  final int maxInterests;

  /// Loads both. The caller's own choices are allowed to fail — a first-time account has none, and the
  /// picker is still useful — but the vocabulary is not, since without it there is nothing to show.
  static Future<InterestsData> load(Services services) async {
    final topics = await services.profiles.interestVocabulary();
    MyInterests? mine;
    try {
      mine = await services.profiles.myInterests();
    } catch (_) {
      mine = null;
    }
    return InterestsData(
      topics: topics,
      // Keys the vocabulary no longer carries would be refused on save, so they are dropped here.
      chosen: {...?mine?.keys}..retainWhere((key) => topics.any((topic) => topic.key == key)),
      maxInterests: mine?.maxInterests ?? 30,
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
            style: TextStyle(color: full ? colors.warning : colors.textMuted, fontSize: 12),
          ),
        ),
        for (final entry in groups.entries) ...[
          Padding(
            padding: const EdgeInsetsDirectional.only(top: Space.x16, bottom: Space.x8),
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
                  tooltip: topic.hashtags.isEmpty ? null : topic.hashtags.take(4).map((tag) => '#$tag').join(' '),
                  onSelected: !enabled || (full && !selected.contains(topic.key))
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

/// Onboarding's interests step. Skippable, and a real write: Next saves with `PUT /users/me/interests`.
class OnboardingInterestsStep extends StatefulWidget {
  const OnboardingInterestsStep({super.key, required this.onNext, required this.skip});

  final VoidCallback onNext;

  /// The "Not now" control, supplied by onboarding so every step's skip looks the same.
  final Widget skip;

  @override
  State<OnboardingInterestsStep> createState() => _OnboardingInterestsStepState();
}

class _OnboardingInterestsStepState extends State<OnboardingInterestsStep> {
  InterestsData? _data;
  Object? _error;
  final Set<String> _selected = {};
  bool _saving = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() => _error = null);
    try {
      final data = await InterestsData.load(NexoraScope.of(context));
      if (!mounted) return;
      setState(() {
        _data = data;
        _selected
          ..clear()
          ..addAll(data.chosen);
      });
    } catch (error) {
      if (mounted) setState(() => _error = error);
    }
  }

  Future<void> _save() async {
    final data = _data;
    if (data == null || _selected.isEmpty || _setEquals(_selected, data.chosen)) {
      widget.onNext();
      return;
    }
    setState(() => _saving = true);
    try {
      await NexoraScope.of(context).profiles.replaceInterests(_selected);
    } catch (error) {
      // Non-blocking, like every onboarding step: interests can be changed later from Settings.
      if (mounted) showMessage(context, describeError(error), isError: true);
    }
    if (!mounted) return;
    setState(() => _saving = false);
    widget.onNext();
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final data = _data;

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Padding(
          padding: const EdgeInsetsDirectional.fromSTEB(Space.x24, Space.x16, Space.x24, 0),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(l10n.onboardingInterestsTitle, style: Theme.of(context).textTheme.titleLarge),
              const SizedBox(height: Space.x8),
              Text(l10n.onboardingInterestsBody, style: TextStyle(color: colors.textMuted, height: 1.45)),
            ],
          ),
        ),
        Expanded(
          child: _error != null
              ? ErrorStateView(error: _error!, onRetry: _load)
              : data == null
                  ? const LoadingState()
                  : data.topics.isEmpty
                      ? EmptyStateView(
                          title: l10n.interestsEmptyTitle,
                          message: l10n.interestsEmptyBody,
                          icon: Icons.interests_outlined,
                        )
                      : SingleChildScrollView(
                          padding: const EdgeInsetsDirectional.fromSTEB(Space.x24, Space.x16, Space.x24, Space.x16),
                          child: InterestPicker(
                            topics: data.topics,
                            selected: _selected,
                            maxInterests: data.maxInterests,
                            enabled: !_saving,
                            onToggle: (key) => setState(() {
                              if (!_selected.remove(key)) _selected.add(key);
                            }),
                          ),
                        ),
        ),
        SafeArea(
          top: false,
          child: Padding(
            padding: const EdgeInsetsDirectional.fromSTEB(Space.x24, Space.x8, Space.x24, Space.x16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                FilledButton(
                  key: const Key('interests-next'),
                  onPressed: _saving ? null : _save,
                  style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(48)),
                  child: _saving
                      ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2))
                      : Text(l10n.actionNext),
                ),
                widget.skip,
              ],
            ),
          ),
        ),
      ],
    );
  }
}

/// `/settings/interests`: the same picker, reachable any time from Settings and Edit profile.
class InterestsScreen extends StatefulWidget {
  const InterestsScreen({super.key});

  @override
  State<InterestsScreen> createState() => _InterestsScreenState();
}

class _InterestsScreenState extends State<InterestsScreen> {
  InterestsData? _data;
  Object? _error;
  final Set<String> _selected = {};
  bool _saving = false;

  bool get _dirty => _data != null && !_setEquals(_selected, _data!.chosen);

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() => _error = null);
    try {
      final data = await InterestsData.load(NexoraScope.of(context));
      if (!mounted) return;
      setState(() {
        _data = data;
        _selected
          ..clear()
          ..addAll(data.chosen);
      });
    } catch (error) {
      if (mounted) setState(() => _error = error);
    }
  }

  Future<void> _save() async {
    final data = _data;
    if (data == null) return;
    final l10n = L10n.of(context);
    setState(() => _saving = true);
    try {
      final saved = await NexoraScope.of(context).profiles.replaceInterests(_selected);
      if (!mounted) return;
      setState(() {
        _data = InterestsData(topics: data.topics, chosen: saved.keys, maxInterests: saved.maxInterests);
        _selected
          ..clear()
          ..addAll(saved.keys);
      });
      showMessage(context, l10n.interestsSaved);
    } catch (error) {
      if (mounted) showMessage(context, describeError(error), isError: true);
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final data = _data;

    return Scaffold(
      appBar: AppBar(
        title: Text(l10n.interestsTitle),
        actions: [
          Padding(
            padding: const EdgeInsetsDirectional.all(Space.x8),
            child: FilledButton(
              onPressed: _saving || !_dirty ? null : _save,
              style: FilledButton.styleFrom(minimumSize: const Size(64, 40)),
              child: _saving
                  ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2))
                  : Text(l10n.actionSave),
            ),
          ),
        ],
      ),
      body: _error != null
          ? ErrorStateView(error: _error!, onRetry: _load)
          : data == null
              ? const LoadingState()
              : RefreshIndicator(
                  onRefresh: _load,
                  child: data.topics.isEmpty
                      ? ListView(
                          physics: const AlwaysScrollableScrollPhysics(),
                          children: [
                            EmptyStateView(
                              title: l10n.interestsEmptyTitle,
                              message: l10n.interestsEmptyBody,
                              icon: Icons.interests_outlined,
                            ),
                          ],
                        )
                      : ListView(
                          physics: const AlwaysScrollableScrollPhysics(),
                          padding: const EdgeInsetsDirectional.all(Space.x16),
                          children: [
                            Text(l10n.interestsExplainer, style: TextStyle(color: colors.textMuted, height: 1.45)),
                            const SizedBox(height: Space.x12),
                            InterestPicker(
                              topics: data.topics,
                              selected: _selected,
                              maxInterests: data.maxInterests,
                              enabled: !_saving,
                              onToggle: (key) => setState(() {
                                if (!_selected.remove(key)) _selected.add(key);
                              }),
                            ),
                            if (_selected.isNotEmpty) ...[
                              const SizedBox(height: Space.x16),
                              Align(
                                alignment: AlignmentDirectional.centerStart,
                                child: TextButton(
                                  onPressed: _saving ? null : () => setState(_selected.clear),
                                  style: TextButton.styleFrom(minimumSize: const Size(48, 48)),
                                  child: Text(l10n.interestsClear),
                                ),
                              ),
                            ],
                          ],
                        ),
                ),
    );
  }
}

bool _setEquals(Set<String> a, Set<String> b) => a.length == b.length && a.containsAll(b);
