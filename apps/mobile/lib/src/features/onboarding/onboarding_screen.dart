import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/app_config.dart';
import '../../models/community.dart';
import '../../models/search.dart';
import '../../models/user_summary.dart';
import '../../services/services.dart';
import '../../theme/brand.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../widgets/avatar.dart';
import '../../widgets/states.dart';

/// Onboarding.
///
/// Every step is **skippable** and every step does real work — the profile step writes through
/// `PATCH /users/me/profile`, the people step actually follows, the privacy step actually writes a privacy
/// setting. A tour that collects answers and discards them is worse than no tour, because the user believes
/// they have configured something.
///
/// Interests are deliberately absent: there is no interests endpoint on this server, and a screen that
/// harvested topic choices into nothing would be exactly the kind of decorative step this rule exists to
/// prevent. When `user_interests` gets a writer, this is where its step goes.
class OnboardingScreen extends StatefulWidget {
  const OnboardingScreen({super.key});

  @override
  State<OnboardingScreen> createState() => _OnboardingScreenState();
}

class _OnboardingScreenState extends State<OnboardingScreen> {
  final _controller = PageController();
  int _index = 0;

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  void _next() {
    if (_index >= 3) {
      _finish();
      return;
    }
    _controller.nextPage(duration: const Duration(milliseconds: 250), curve: Curves.easeOut);
  }

  void _finish() {
    NexoraScope.of(context).analytics.record('onboarding_completed');
    context.go('/feed');
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;

    return Scaffold(
      appBar: AppBar(
        automaticallyImplyLeading: false,
        title: Row(
          children: [
            for (var step = 0; step < 4; step++)
              Expanded(
                child: Container(
                  height: 3,
                  margin: const EdgeInsets.only(right: Space.x4),
                  decoration: BoxDecoration(
                    color: step <= _index ? colors.accent : colors.border,
                    borderRadius: BorderRadius.circular(999),
                  ),
                ),
              ),
          ],
        ),
        actions: [
          TextButton(
            onPressed: _finish,
            child: Text(l10n.actionSkip),
          ),
        ],
      ),
      body: PageView(
        controller: _controller,
        physics: const NeverScrollableScrollPhysics(),
        onPageChanged: (index) => setState(() => _index = index),
        children: [
          _WelcomeStep(onNext: _next),
          _ProfileStep(onNext: _next),
          _PeopleStep(onNext: _next),
          _PrivacyStep(onDone: _finish),
        ],
      ),
    );
  }
}

class _WelcomeStep extends StatelessWidget {
  const _WelcomeStep({required this.onNext});

  final VoidCallback onNext;

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;

    return Padding(
      padding: const EdgeInsets.all(Space.x24),
      child: Column(
        children: [
          const Spacer(),
          Text(
            Brand.name,
            style: Theme.of(context).textTheme.headlineMedium?.copyWith(
                  fontWeight: FontWeight.w700,
                  color: colors.accent,
                ),
          ),
          const SizedBox(height: Space.x12),
          Text(
            l10n.onboardingWelcomeTitle,
            textAlign: TextAlign.center,
            style: Theme.of(context).textTheme.titleLarge,
          ),
          const SizedBox(height: Space.x8),
          Text(
            l10n.onboardingWelcomeBody,
            textAlign: TextAlign.center,
            style: TextStyle(color: colors.textMuted, height: 1.45),
          ),
          const Spacer(),
          SizedBox(
            width: double.infinity,
            child: FilledButton(onPressed: onNext, child: Text(l10n.actionNext)),
          ),
        ],
      ),
    );
  }
}

class _ProfileStep extends StatefulWidget {
  const _ProfileStep({required this.onNext});

  final VoidCallback onNext;

  @override
  State<_ProfileStep> createState() => _ProfileStepState();
}

class _ProfileStepState extends State<_ProfileStep> {
  final _bio = TextEditingController();
  final _location = TextEditingController();
  bool _saving = false;

  @override
  void dispose() {
    _bio.dispose();
    _location.dispose();
    super.dispose();
  }

  Future<void> _save() async {
    if (_bio.text.trim().isEmpty && _location.text.trim().isEmpty) {
      widget.onNext();
      return;
    }
    setState(() => _saving = true);
    final services = NexoraScope.of(context);
    try {
      await services.profiles.updateOwn(
        bio: _bio.text.trim(),
        locationText: _location.text.trim(),
      );
      await services.session.refreshProfile();
    } catch (error) {
      // Non-blocking: onboarding must not become a wall somebody cannot get past. The bio can be added
      // later from the profile screen, and the error is still reported.
      if (mounted) showMessage(context, describeError(error), isError: true);
    }
    if (mounted) {
      setState(() => _saving = false);
      widget.onNext();
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final config = NexoraScope.of(context).config.config;
    final me = NexoraScope.of(context).session.me;

    return Padding(
      padding: const EdgeInsets.all(Space.x24),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          const SizedBox(height: Space.x16),
          Text(l10n.onboardingProfileTitle, style: Theme.of(context).textTheme.titleLarge),
          const SizedBox(height: Space.x8),
          Text(
            'A line about yourself helps people know they\u2019ve found the right person.',
            style: TextStyle(color: colors.textMuted, height: 1.45),
          ),
          const SizedBox(height: Space.x24),
          if (me != null)
            Row(
              children: [
                Avatar(label: me.title, seed: me.userId, size: 52),
                const SizedBox(width: Space.x12),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(me.title, style: const TextStyle(fontWeight: FontWeight.w600)),
                      if (me.handle != null)
                        Text('@${me.handle}',
                            style: TextStyle(color: colors.textMuted, fontSize: 12)),
                    ],
                  ),
                ),
              ],
            ),
          const SizedBox(height: Space.x20),
          TextField(
            controller: _bio,
            maxLines: 3,
            maxLength: config.bioMaxChars,
            enabled: !_saving,
            textCapitalization: TextCapitalization.sentences,
            decoration: const InputDecoration(labelText: 'Bio', alignLabelWithHint: true),
          ),
          const SizedBox(height: Space.x12),
          TextField(
            controller: _location,
            maxLength: 100,
            enabled: !_saving,
            decoration: const InputDecoration(labelText: 'Location', counterText: ''),
          ),
          const Spacer(),
          FilledButton(
            onPressed: _saving ? null : _save,
            child: _saving
                ? const SizedBox(
                    width: 18,
                    height: 18,
                    child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white),
                  )
                : Text(l10n.actionNext),
          ),
        ],
      ),
    );
  }
}

class _PeopleStep extends StatefulWidget {
  const _PeopleStep({required this.onNext});

  final VoidCallback onNext;

  @override
  State<_PeopleStep> createState() => _PeopleStepState();
}

class _PeopleStepState extends State<_PeopleStep> {
  List<Recommendation> _people = const [];
  Map<String, UserSummary> _profiles = const {};
  List<Community> _communities = const [];
  final _followed = <String>{};
  final _joined = <String>{};
  bool _loading = true;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    final services = NexoraScope.of(context);
    final people = await services.discovery.people(limit: 12).catchError((_) => <Recommendation>[]);
    final profiles = people.isEmpty
        ? <String, UserSummary>{}
        : await services.profiles.summaries(people.map((r) => r.candidateId));
    final communities = await services.communities
        .discover(limit: 6)
        .then((page) => page.items)
        .catchError((_) => <Community>[]);

    if (!mounted) return;
    setState(() {
      _people = people;
      _profiles = profiles;
      _communities = communities;
      _loading = false;
    });
  }

  Future<void> _follow(Recommendation recommendation) async {
    final services = NexoraScope.of(context);
    setState(() => _followed.add(recommendation.candidateId));
    try {
      await services.social.follow(recommendation.candidateId);
      services.analytics.record('follow_created', properties: {'source': 'onboarding'});
      await services.discovery.acceptRecommendation(
        domain: recommendation.domain,
        candidateId: recommendation.candidateId,
      );
    } catch (error) {
      if (!mounted) return;
      setState(() => _followed.remove(recommendation.candidateId));
      showMessage(context, describeError(error), isError: true);
    }
  }

  Future<void> _join(Community community) async {
    final services = NexoraScope.of(context);
    setState(() => _joined.add(community.id));
    try {
      await services.communities.join(community.id);
    } catch (error) {
      if (!mounted) return;
      setState(() => _joined.remove(community.id));
      showMessage(context, describeError(error), isError: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final hasSuggestions = _people.isNotEmpty || _communities.isNotEmpty;

    return Column(
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(Space.x24, Space.x16, Space.x24, 0),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(l10n.onboardingPeopleTitle, style: Theme.of(context).textTheme.titleLarge),
              const SizedBox(height: Space.x8),
              Text(
                'Your feed fills up as you follow people.',
                style: TextStyle(color: colors.textMuted, height: 1.45),
              ),
            ],
          ),
        ),
        Expanded(
          child: _loading
              ? const LoadingState()
              : !hasSuggestions
                  ? const EmptyStateView(
                      title: 'Nothing to suggest yet',
                      message: 'Nexora needs a little activity before it can recommend anyone. '
                          'Search for people you know instead.',
                      icon: Icons.person_search_outlined,
                    )
                  : ListView(
                      padding: const EdgeInsets.symmetric(vertical: Space.x16),
                      children: [
                        for (final recommendation in _people)
                          if (_profiles[recommendation.candidateId] != null)
                            ListTile(
                              leading: Avatar(
                                label: _profiles[recommendation.candidateId]!.title,
                                seed: recommendation.candidateId,
                              ),
                              title: Text(
                                _profiles[recommendation.candidateId]!.title,
                                style: const TextStyle(fontSize: 14, fontWeight: FontWeight.w600),
                              ),
                              subtitle: Text(
                                recommendation.reason ?? 'Suggested for you',
                                style: TextStyle(color: colors.textMuted, fontSize: 12),
                              ),
                              trailing: _followed.contains(recommendation.candidateId)
                                  ? Icon(Icons.check, color: colors.success)
                                  : OutlinedButton(
                                      onPressed: () => _follow(recommendation),
                                      style: OutlinedButton.styleFrom(
                                        minimumSize: const Size(0, 32),
                                        padding: const EdgeInsets.symmetric(horizontal: Space.x12),
                                        textStyle: const TextStyle(fontSize: 13),
                                      ),
                                      child: Text(l10n.actionFollow),
                                    ),
                            ),
                        if (_communities.isNotEmpty) ...[
                          Padding(
                            padding: const EdgeInsets.fromLTRB(
                                Space.x16, Space.x20, Space.x16, Space.x8),
                            child: Text(
                              l10n.onboardingCommunitiesTitle,
                              style: const TextStyle(fontWeight: FontWeight.w600),
                            ),
                          ),
                          for (final community in _communities)
                            ListTile(
                              leading: Container(
                                width: 40,
                                height: 40,
                                alignment: Alignment.center,
                                decoration: BoxDecoration(
                                    color: colors.surfaceSunken, shape: BoxShape.circle),
                                child: Icon(Icons.groups_outlined,
                                    size: 19, color: colors.textMuted),
                              ),
                              title: Text(
                                community.name,
                                style: const TextStyle(fontSize: 14, fontWeight: FontWeight.w600),
                              ),
                              subtitle: Text(
                                '${community.memberCount} members',
                                style: TextStyle(color: colors.textMuted, fontSize: 12),
                              ),
                              trailing: _joined.contains(community.id)
                                  ? Icon(Icons.check, color: colors.success)
                                  : OutlinedButton(
                                      onPressed: () => _join(community),
                                      style: OutlinedButton.styleFrom(
                                        minimumSize: const Size(0, 32),
                                        padding: const EdgeInsets.symmetric(horizontal: Space.x12),
                                        textStyle: const TextStyle(fontSize: 13),
                                      ),
                                      child: Text(l10n.actionJoin),
                                    ),
                            ),
                        ],
                      ],
                    ),
        ),
        SafeArea(
          child: Padding(
            padding: const EdgeInsets.all(Space.x24),
            child: SizedBox(
              width: double.infinity,
              child: FilledButton(onPressed: widget.onNext, child: Text(l10n.actionNext)),
            ),
          ),
        ),
      ],
    );
  }
}

class _PrivacyStep extends StatefulWidget {
  const _PrivacyStep({required this.onDone});

  final VoidCallback onDone;

  @override
  State<_PrivacyStep> createState() => _PrivacyStepState();
}

class _PrivacyStepState extends State<_PrivacyStep> {
  Audience _audience = Audience.public;
  bool _saving = false;

  Future<void> _save() async {
    setState(() => _saving = true);
    try {
      // A real write. This is the setting that decides who sees everything the user posts from now on, so
      // collecting the answer and not applying it would be the most consequential kind of decorative step.
      await NexoraScope.of(context).account.updatePrivacy({
        'privacy.posts.default_audience': _audience.wire,
      });
    } catch (error) {
      if (mounted) showMessage(context, describeError(error), isError: true);
    }
    if (mounted) {
      setState(() => _saving = false);
      widget.onDone();
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;

    return Padding(
      padding: const EdgeInsets.all(Space.x24),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          const SizedBox(height: Space.x16),
          Text(l10n.onboardingPrivacyTitle, style: Theme.of(context).textTheme.titleLarge),
          const SizedBox(height: Space.x8),
          Text(
            'This is the default for new posts. You can change it per post, and change this any time in '
            'Settings.',
            style: TextStyle(color: colors.textMuted, height: 1.45),
          ),
          const SizedBox(height: Space.x20),
          RadioGroup<Audience>(
            groupValue: _audience,
            onChanged: (next) {
              if (_saving) return;
              setState(() => _audience = next ?? _audience);
            },
            child: Column(
              children: [
                for (final value in const [Audience.public, Audience.followers, Audience.friends])
                  RadioListTile<Audience>(
                    value: value,
                    title: Text(value.label),
                    subtitle: Text(value.description),
                    contentPadding: EdgeInsets.zero,
                  ),
              ],
            ),
          ),
          const Spacer(),
          Text(
            l10n.onboardingDoneBody,
            textAlign: TextAlign.center,
            style: TextStyle(color: colors.textSubtle, fontSize: 12),
          ),
          const SizedBox(height: Space.x12),
          FilledButton(
            onPressed: _saving ? null : _save,
            child: _saving
                ? const SizedBox(
                    width: 18,
                    height: 18,
                    child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white),
                  )
                : Text(l10n.actionDone),
          ),
        ],
      ),
    );
  }
}
