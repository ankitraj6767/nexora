import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:image_picker/image_picker.dart';

import '../../config/environment.dart';

import '../../core/api_exception.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../models/account_preferences.dart';
import '../../models/app_config.dart';
import '../../models/community.dart';
import '../../models/search.dart';
import '../../models/settings.dart';
import '../../models/user_summary.dart';
import '../../services/media_service.dart';
import '../../services/onboarding_service.dart';
import '../../services/services.dart';
import '../../theme/brand.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../widgets/avatar.dart';
import '../../util/l10n_format.dart';
import '../../widgets/post_media.dart';
import '../../widgets/states.dart';
import '../profile/handle_editor.dart';
import '../profile/interests.dart';
import '../settings/content_languages_editor.dart';
import '../settings/notification_settings_screen.dart';
import 'onboarding_flow.dart';

/// Onboarding.
///
/// Every step is **skippable** and every step does real work — the photo step uploads through the media
/// pipeline and sets `avatarMediaId`, the username step changes the handle through `PATCH /users/me/handle`,
/// the profile step writes through `PATCH /users/me/profile`, the interests step replaces the account's
/// topics with `PUT /users/me/interests`, the people step actually follows, the notifications step writes
/// preferences and only then asks the OS, and the privacy step actually writes a privacy setting. A tour
/// that collects answers and discards them is worse than no tour, because the user believes they have
/// configured something.
///
/// The display-name step writes `displayName` through the same `PATCH /users/me/profile`, the languages
/// step writes the account locale through `PATCH /users/me/preferences`, and suggested communities are
/// their own step, as on the web. The order and the skip rules live in [OnboardingProgress]; each
/// transition reports `onboarding_step_viewed` / `_completed` / `_skipped` (`step`, `stepKey`,
/// `elapsedMs`), and the done step reports `onboarding_completed` once.
class OnboardingScreen extends StatefulWidget {
  const OnboardingScreen({super.key});

  @override
  State<OnboardingScreen> createState() => _OnboardingScreenState();
}

class _OnboardingScreenState extends State<OnboardingScreen> {
  final _controller = PageController();
  final _progress = OnboardingProgress();
  bool _finished = false;
  bool _syncing = false;
  bool _legacy = false;
  bool _serverKnown = false;
  late final Services _services;
  late final OnboardingService _onboarding;
  late final int _ownerGeneration;
  late final String? _owner;

  bool get _owns => mounted && _owner != null &&
      _services.session.profileCacheOwner == _owner &&
      _services.api.sessionGeneration == _ownerGeneration;

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _onboarding = OnboardingService(_services.api);
    _owner = _services.session.profileCacheOwner;
    _ownerGeneration = _services.api.sessionGeneration;
    _record('onboarding_step_viewed');
    _initialize();
  }

  Future<void> _initialize() async {
    if (!_owns) return;
    // Initial start is nonblocking for the optional wizard. Subsequent step
    // actions can idempotently create the same row if this request fails.
    _syncing = true;
    try {
      final receipt = await _onboarding.start();
      if (!_owns || _finished) return;
      _serverKnown = true;
      if (receipt.state == 'COMPLETED') {
        await _dismissCompleted();
        return;
      }
      if (receipt.state == 'IN_PROGRESS') {
        _progress.restore(receipt.completed, receipt.skipped);
        setState(() {});
        WidgetsBinding.instance.addPostFrameCallback((_) {
          if (_owns && !_finished && _controller.hasClients) {
            _controller.jumpToPage(_progress.index);
          }
        });
      }
    } on ApiException catch (error) {
      if (_owns && error.status == 404) _legacy = true;
    } catch (_) {
      // No server progress was confirmed; the first step can retry the action.
    } finally {
      if (_owns && !_finished) setState(() => _syncing = false);
    }
  }

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  void _record(String name) =>
      NexoraScope.of(context).analytics.record(name, properties: _progress.stepProperties());

  /// The current step was done.
  Future<void> _next() => _decide(skipped: false);

  /// The current step was left without doing it — "Not now" or the app bar's Skip.
  Future<void> _skip() => _decide(skipped: true);

  Future<void> _decide({required bool skipped}) async {
    if (!_owns || _finished || _syncing || (skipped && !_progress.current.skippable)) return;
    final number = _progress.current.canonicalNumber;
    if (number == null) {
      _progress.complete();
      await _finish();
      return;
    }
    if (!_legacy) {
      setState(() => _syncing = true);
      try {
        final receipt = await _onboarding.step(number, skipped: skipped);
        if (!_owns || _finished) return;
        _serverKnown = true;
        if (receipt.state == 'COMPLETED') {
          await _dismissCompleted();
          return;
        }
        if (receipt.state != 'IN_PROGRESS' ||
            !(skipped ? receipt.skipped : receipt.completed).contains(number)) {
          throw const FormatException('Onboarding step was not confirmed.');
        }
      } on ApiException catch (error) {
        if (!mounted || !_owns) return;
        if (error.status != 404 || _serverKnown) {
          showMessage(context, describeError(error), isError: true);
          return;
        }
        _legacy = true;
      } catch (error) {
        if (mounted && _owns) showMessage(context, describeError(error), isError: true);
        return;
      } finally {
        if (_owns && !_finished) setState(() => _syncing = false);
      }
    }
    if (!_owns || _finished) return;
    _record(skipped ? 'onboarding_step_skipped' : 'onboarding_step_completed');
    _moveTo(skipped ? _progress.skip() : _progress.complete());
  }

  void _moveTo(OnboardingStep? step) {
    if (step == null) {
      _finish();
      return;
    }
    setState(() {});
    _record('onboarding_step_viewed');
    _controller.animateToPage(
      _progress.index,
      duration: const Duration(milliseconds: 250),
      curve: Curves.easeOut,
    );
  }

  Future<void> _finish() async {
    if (!_owns || _finished || _syncing) return;
    var reportCompletion = _legacy;
    if (!_legacy) {
      setState(() => _syncing = true);
      try {
        final receipt = await _onboarding.complete();
        if (!_owns || _finished) return;
        if (receipt.state != 'COMPLETED') throw const FormatException('Onboarding completion was not confirmed.');
        reportCompletion = receipt.newlyCompleted;
      } on ApiException catch (error) {
        if (!mounted || !_owns) return;
        if (error.status != 404 || _serverKnown) {
          showMessage(context, describeError(error), isError: true);
          return;
        }
        // Actual local completion on old servers is still an analytics event;
        // there is no claim of a server-side durable receipt.
        reportCompletion = true;
      } catch (error) {
        if (mounted && _owns) showMessage(context, describeError(error), isError: true);
        return;
      } finally {
        if (_owns && !_finished) setState(() => _syncing = false);
      }
    }
    if (!_owns || _finished) return;
    if (reportCompletion) {
      _services.analytics.record('onboarding_completed', properties: _progress.completedProperties());
    }
    await _dismissCompleted();
  }

  Future<void> _dismissCompleted() async {
    if (!_owns || _finished) return;
    _finished = true;
    await _services.session.dismissOnboarding();
    if (mounted && _owns) context.go('/feed');
  }

  /// "Skip for now" on the welcome step: out of onboarding without walking every step, as the web offers.
  /// Not `onboarding_completed` — nothing was completed.
  Future<void> _leave() async {
    if (!_owns || _finished) return;
    _finished = true;
    _record('onboarding_step_skipped');
    await NexoraScope.of(context).session.dismissOnboarding();
    if (mounted) context.go('/feed');
  }

  Widget _stepFor(OnboardingStep step) {
    final notNow = _NotNow(onPressed: _skip);
    return switch (step) {
      OnboardingStep.welcome => _WelcomeStep(onNext: _next, onLeave: _leave),
      OnboardingStep.displayName => _DisplayNameStep(onNext: _next, skip: notNow),
      OnboardingStep.photo => _PhotoStep(onNext: _next, onSkip: _skip),
      OnboardingStep.handle => _HandleStep(onNext: _next, onSkip: _skip),
      OnboardingStep.profile => _ProfileStep(onNext: _next),
      OnboardingStep.interests => OnboardingInterestsStep(onNext: _next, skip: notNow),
      OnboardingStep.languages => _LanguagesStep(onNext: _next, skip: notNow),
      OnboardingStep.people => _PeopleStep(
          onNext: _next,
          onFollowed: () => _progress.connectionsMade += 1,
        ),
      OnboardingStep.communities => _CommunitiesStep(
          onNext: _next,
          skip: notNow,
          onJoined: () => _progress.communitiesJoined += 1,
        ),
      OnboardingStep.notifications => _NotificationsStep(onNext: _next, onSkip: _skip),
      OnboardingStep.privacy => _PrivacyStep(onNext: _next),
      OnboardingStep.done => _DoneStep(onDone: _next),
    };
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final steps = _progress.steps;
    final index = _progress.index;

    return Scaffold(
      appBar: AppBar(
        automaticallyImplyLeading: false,
        title: Semantics(
          label: l10n.onboardingStepOf(index + 1, steps.length),
          excludeSemantics: true,
          child: Row(
            children: [
              for (var step = 0; step < steps.length; step++)
                Expanded(
                  child: Container(
                    height: 3,
                    margin: const EdgeInsetsDirectional.only(end: Space.x4),
                    decoration: BoxDecoration(
                      color: step <= index ? colors.accent : colors.border,
                      borderRadius: BorderRadius.circular(999),
                    ),
                  ),
                ),
            ],
          ),
        ),
        actions: [
          if (_progress.current.skippable)
            TextButton(
              key: const Key('onboarding-skip-step'),
              onPressed: _syncing ? null : _skip,
              child: Text(l10n.actionSkip),
            ),
        ],
      ),
      body: Column(
        children: [
          if (_syncing) const LinearProgressIndicator(),
          Expanded(child: PageView(
            controller: _controller,
            physics: const NeverScrollableScrollPhysics(),
            children: [for (final step in steps) _stepFor(step)],
          )),
        ],
      ),
    );
  }
}

class _WelcomeStep extends StatelessWidget {
  const _WelcomeStep({required this.onNext, required this.onLeave});

  final VoidCallback onNext;
  final VoidCallback onLeave;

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
            l10n.onboardingWelcomeTitle(Brand.name),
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
          TextButton(
            key: const Key('onboarding-leave'),
            onPressed: onLeave,
            style: TextButton.styleFrom(minimumSize: const Size.fromHeight(48)),
            child: Text(l10n.onboardingSkipForNow),
          ),
        ],
      ),
    );
  }
}

/// The name shown beside the handle. Registration already chose one, so it is prefilled and "Not now"
/// keeps it; a change goes through `PATCH /users/me/profile {displayName}` with the same rules the profile
/// editor applies. A refused name keeps the person on the step with the text they typed.
class _DisplayNameStep extends StatefulWidget {
  const _DisplayNameStep({required this.onNext, required this.skip});

  final VoidCallback onNext;
  final Widget skip;

  @override
  State<_DisplayNameStep> createState() => _DisplayNameStepState();
}

class _DisplayNameStepState extends State<_DisplayNameStep> {
  late final TextEditingController _name =
      TextEditingController(text: NexoraScope.of(context).session.me?.displayName ?? '');
  String? _error;
  bool _saving = false;

  @override
  void dispose() {
    _name.dispose();
    super.dispose();
  }

  Future<void> _save() async {
    final l10n = L10n.of(context);
    final services = NexoraScope.of(context);
    final name = _name.text.trim();
    final maxChars = services.config.config.displayNameMaxChars;
    // Blank and length locally, in code points as the server counts them; the character rules are the
    // server's, and its refusal is shown as it words it.
    final problem = name.isEmpty
        ? l10n.editProfileDisplayNameBlank
        : name.runes.length > maxChars
            ? l10n.editProfileDisplayNameTooLong(maxChars)
            : null;
    if (problem != null) {
      setState(() => _error = problem);
      return;
    }
    if (name == (services.session.me?.displayName ?? '')) {
      widget.onNext();
      return;
    }
    setState(() {
      _saving = true;
      _error = null;
    });
    try {
      await services.profiles.updateOwn(displayName: name);
      await services.session.refreshProfile();
      if (mounted) widget.onNext();
    } on ApiException catch (e) {
      if (mounted) setState(() => _error = e.fieldMessage('displayName') ?? e.message);
    } catch (error) {
      if (mounted) setState(() => _error = describeError(error));
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final config = NexoraScope.of(context).config.config;
    return SingleChildScrollView(
      padding: const EdgeInsetsDirectional.all(Space.x24),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          const SizedBox(height: Space.x16),
          Text(l10n.onboardingNameTitle, style: Theme.of(context).textTheme.titleLarge),
          const SizedBox(height: Space.x8),
          Text(l10n.onboardingNameBody, style: TextStyle(color: colors.textMuted, height: 1.45)),
          const SizedBox(height: Space.x24),
          TextField(
            key: const Key('onboarding-display-name'),
            controller: _name,
            enabled: !_saving,
            maxLength: config.displayNameMaxChars,
            textCapitalization: TextCapitalization.words,
            autofillHints: const [AutofillHints.name],
            decoration: InputDecoration(
              labelText: l10n.editProfileDisplayName,
              errorText: _error,
            ),
            onChanged: (_) {
              if (_error != null) setState(() => _error = null);
            },
            onSubmitted: (_) => _save(),
          ),
          const SizedBox(height: Space.x16),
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
          widget.skip,
        ],
      ),
    );
  }
}

/// The account's language: what the server writes emails and notifications in and formats dates with,
/// through `PATCH /users/me/preferences {locale}`. Preselected from the account (registration records the
/// device's) or the device. Picking a language the app has screens for switches the app too, since that is
/// plainly what somebody choosing Hindi here wants; the others say the app stays in its current language.
///
/// Below it, the languages somebody reads posts in (`contentLanguages`, V1073), in the same ordered editor as
/// Settings. With none stored yet, the account language's own language is preselected — in the list, where
/// it can be removed — and nothing else is guessed. Sent in the same PATCH, only when it differs from what is
/// stored. The translation choice is left to Settings: nothing translates yet, and a first-run step is not
/// the place to ask about a feature that does not exist.
class _LanguagesStep extends StatefulWidget {
  const _LanguagesStep({required this.onNext, required this.skip});

  final VoidCallback onNext;
  final Widget skip;

  @override
  State<_LanguagesStep> createState() => _LanguagesStepState();
}

class _LanguagesStepState extends State<_LanguagesStep> {
  String? _saved;
  String? _chosen;
  List<String> _storedReading = const [];
  List<String> _reading = const [];
  bool _loading = true;
  bool _saving = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  /// The closest offered tag to [tag]: exact, then same language.
  static String? _closest(String tag) {
    final lower = tag.toLowerCase().replaceAll('_', '-');
    for (final (value, _) in accountLocales) {
      if (value.toLowerCase() == lower) return value;
    }
    final language = lower.split('-').first;
    for (final (value, _) in accountLocales) {
      if (value.toLowerCase().split('-').first == language) return value;
    }
    return null;
  }

  Future<void> _load() async {
    final services = NexoraScope.of(context);
    final device = (services.settings.locale ?? WidgetsBinding.instance.platformDispatcher.locale)
        .toLanguageTag();
    String? saved;
    var storedReading = const <String>[];
    try {
      final preferences = await services.account.preferences();
      saved = preferences.locale;
      storedReading = preferences.contentLanguages;
    } catch (_) {
      // Without the saved value the device's language is the default; saving still works.
    }
    if (!mounted) return;
    final chosen = (saved == null ? null : _closest(saved)) ?? _closest(device) ?? accountLocales.first.$1;
    setState(() {
      _saved = saved;
      _chosen = chosen;
      _storedReading = storedReading;
      _reading = storedReading.isNotEmpty ? storedReading : normaliseContentLanguages([chosen]);
      _loading = false;
    });
  }

  Future<void> _save() async {
    final chosen = _chosen;
    if (chosen == null) return;
    final services = NexoraScope.of(context);
    final current = services.settings.locale ?? Localizations.localeOf(context);
    setState(() {
      _saving = true;
      _error = null;
    });
    try {
      final readingChanged = !listEquals(_reading, _storedReading);
      if (chosen != _saved || readingChanged) {
        await services.account.updatePreferences(
          locale: chosen != _saved ? chosen : null,
          contentLanguages: readingChanged ? _reading : null,
        );
        _saved = chosen;
        _storedReading = _reading;
      }
      final language = chosen.split('-').first;
      final hasScreens = L10n.supportedLocales.any((locale) => locale.languageCode == language);
      if (hasScreens && current.languageCode != language) await services.settings.setLocale(Locale(language));
      if (mounted) widget.onNext();
    } catch (error) {
      if (mounted) setState(() => _error = describeError(error));
    } finally {
      if (mounted) setState(() => _saving = false);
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
          Text(l10n.onboardingLanguagesTitle, style: Theme.of(context).textTheme.titleLarge),
          const SizedBox(height: Space.x8),
          Text(l10n.onboardingLanguagesBody, style: TextStyle(color: colors.textMuted, height: 1.45)),
          const SizedBox(height: Space.x12),
          Expanded(
            child: _loading
                ? const LoadingState()
                : RadioGroup<String>(
                    groupValue: _chosen,
                    onChanged: (value) {
                      if (_saving || value == null) return;
                      setState(() => _chosen = value);
                    },
                    child: ListView(
                      children: [
                        for (final (value, name) in accountLocales)
                          RadioListTile<String>(
                            value: value,
                            title: Text(name),
                            contentPadding: EdgeInsets.zero,
                          ),
                        const SizedBox(height: Space.x16),
                        ContentLanguagesEditor(
                          key: const Key('onboarding-content-languages'),
                          value: _reading,
                          enabled: !_saving,
                          help: l10n.contentLanguagesOnboardingHelp,
                          onChanged: (next) => setState(() => _reading = next),
                        ),
                      ],
                    ),
                  ),
          ),
          if (_error != null)
            Padding(
              padding: const EdgeInsetsDirectional.only(bottom: Space.x8),
              child: Semantics(
                liveRegion: true,
                child: Text(_error!, style: TextStyle(color: colors.danger, fontSize: 13)),
              ),
            ),
          FilledButton(
            key: const Key('onboarding-languages-next'),
            onPressed: _saving || _loading ? null : _save,
            child: _saving
                ? const SizedBox(
                    width: 18,
                    height: 18,
                    child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white),
                  )
                : Text(_error != null ? l10n.actionRetry : l10n.actionNext),
          ),
          widget.skip,
        ],
      ),
    );
  }
}

/// The username: shown as it is, changeable if the person wants a different one. Registration already chose
/// a handle, so "Not now" keeps it.
class _HandleStep extends StatelessWidget {
  const _HandleStep({required this.onNext, required this.onSkip});

  final VoidCallback onNext;
  final VoidCallback onSkip;

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    return SingleChildScrollView(
      padding: const EdgeInsetsDirectional.all(Space.x24),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          const SizedBox(height: Space.x16),
          Text(l10n.onboardingHandleTitle, style: Theme.of(context).textTheme.titleLarge),
          const SizedBox(height: Space.x8),
          Text(l10n.onboardingHandleBody, style: TextStyle(color: colors.textMuted, height: 1.45)),
          const SizedBox(height: Space.x24),
          HandleEditor(onChanged: (_) => onNext()),
          const SizedBox(height: Space.x8),
          _NotNow(onPressed: onSkip),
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
            l10n.onboardingProfileBody,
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
            decoration: InputDecoration(labelText: l10n.editProfileBio, alignLabelWithHint: true),
          ),
          const SizedBox(height: Space.x12),
          TextField(
            controller: _location,
            maxLength: 100,
            enabled: !_saving,
            decoration: InputDecoration(labelText: l10n.editProfileLocation, counterText: ''),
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
  const _PeopleStep({required this.onNext, required this.onFollowed});

  final VoidCallback onNext;

  /// A follow went through, for `onboarding_completed.connectionsMade`.
  final VoidCallback onFollowed;

  @override
  State<_PeopleStep> createState() => _PeopleStepState();
}

class _PeopleStepState extends State<_PeopleStep> {
  List<Recommendation> _people = const [];
  Map<String, UserSummary> _profiles = const {};
  final _followOutcomes = <String, FollowOutcome>{};
  final _followBusy = <String>{};
  late final String? _peopleOwner;
  late final int _peopleSession;
  bool _loading = true;

  @override
  void initState() {
    super.initState();
    final services = NexoraScope.of(context);
    _peopleOwner = services.session.profileCacheOwner;
    _peopleSession = services.api.sessionGeneration;
    _load();
  }

  Future<void> _load() async {
    final services = NexoraScope.of(context);
    bool current() => mounted && _peopleOwner != null && _peopleOwner == services.session.profileCacheOwner && _peopleSession == services.api.sessionGeneration;
    if (!current()) return;
    final people = await services.discovery.people(limit: 12).catchError((_) => <Recommendation>[]);
    if (!current()) return;
    final profiles = people.isEmpty
        ? <String, UserSummary>{}
        : await services.profiles.summaries(people.map((r) => r.candidateId));

    if (!current()) return;
    setState(() {
      _people = people;
      _profiles = profiles;
      _loading = false;
    });
  }

  Future<void> _follow(Recommendation recommendation) async {
    final services = NexoraScope.of(context);
    final id = recommendation.candidateId;
    bool current() => mounted && _peopleOwner != null &&
        _peopleOwner == services.session.profileCacheOwner && _peopleSession == services.api.sessionGeneration;
    if (!current() || !_people.contains(recommendation) || _followBusy.contains(id) ||
        _followOutcomes.containsKey(id)) {
      return;
    }
    setState(() => _followBusy.add(id));
    try {
      final outcome = await services.social.follow(id);
      if (!current()) return;
      setState(() => _followOutcomes[id] = outcome);
      if (outcome == FollowOutcome.following) {
        widget.onFollowed();
        services.analytics.record('follow_created', properties: {
          'targetUserId': id,
          'source': 'onboarding',
        });
      }
      // A failed ranking signal cannot undo an already confirmed follow.
      await services.discovery.acceptRecommendation(
        domain: recommendation.domain,
        candidateId: id,
      ).catchError((_) {});
    } catch (error) {
      if (mounted && current()) showMessage(context, describeError(error), isError: true);
    } finally {
      if (current()) setState(() => _followBusy.remove(id));
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final hasSuggestions = _people.isNotEmpty;

    return Column(
      children: [
        Padding(
          padding: const EdgeInsetsDirectional.fromSTEB(Space.x24, Space.x16, Space.x24, 0),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(l10n.onboardingPeopleTitle, style: Theme.of(context).textTheme.titleLarge),
              const SizedBox(height: Space.x8),
              Text(
                l10n.onboardingPeopleBody,
                style: TextStyle(color: colors.textMuted, height: 1.45),
              ),
            ],
          ),
        ),
        Expanded(
          child: _loading
              ? const LoadingState()
              : !hasSuggestions
                  ? EmptyStateView(
                      title: l10n.onboardingNothingToSuggest,
                      message: l10n.onboardingNothingToSuggestBody(Brand.name),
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
                                recommendation.reason ?? l10n.discoverSuggested,
                                style: TextStyle(color: colors.textMuted, fontSize: 12),
                              ),
                              trailing: _followOutcomes[recommendation.candidateId] == FollowOutcome.following
                                  ? Icon(Icons.check, color: colors.success)
                                  : _followOutcomes[recommendation.candidateId] == FollowOutcome.pending
                                      ? Text(l10n.actionRequested)
                                      : OutlinedButton(
                                      onPressed: _followBusy.contains(recommendation.candidateId)
                                          ? null : () => _follow(recommendation),
                                      style: OutlinedButton.styleFrom(
                                        minimumSize: const Size(0, 32),
                                        padding: const EdgeInsets.symmetric(horizontal: Space.x12),
                                        textStyle: const TextStyle(fontSize: 13),
                                      ),
                                      child: Text(l10n.actionFollow),
                                    ),
                            ),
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

/// Suggested communities, their own step as on the web (`/onboarding/communities`): recommendations from
/// `GET /recommendations/communities`, each hydrated with `GET /communities/{id}` (there is no batch
/// endpoint), falling back to the directory when there are no recommendations yet. Nudged, never required.
class _CommunitiesStep extends StatefulWidget {
  const _CommunitiesStep({required this.onNext, required this.skip, required this.onJoined});

  final VoidCallback onNext;
  final Widget skip;

  /// A join went through, for `onboarding_completed.communitiesJoined`.
  final VoidCallback onJoined;

  @override
  State<_CommunitiesStep> createState() => _CommunitiesStepState();
}

class _CommunitiesStepState extends State<_CommunitiesStep> {
  List<Community> _communities = const [];
  final _joined = <String>{};
  bool _loading = true;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    final services = NexoraScope.of(context);
    final recommended =
        await services.discovery.communities(limit: 6).catchError((_) => <Recommendation>[]);
    final hydrated = <Community>[];
    for (final recommendation in recommended) {
      try {
        hydrated.add(await services.communities.byId(recommendation.candidateId));
      } catch (_) {
        // A community that cannot be read (removed, private) is left out rather than shown blank.
      }
    }
    final communities = hydrated.isNotEmpty
        ? hydrated
        : await services.communities
            .discover(limit: 6)
            .then((page) => page.items)
            .catchError((_) => <Community>[]);
    if (!mounted) return;
    setState(() {
      _communities = communities;
      _loading = false;
    });
  }

  Future<void> _join(Community community) async {
    final services = NexoraScope.of(context);
    setState(() => _joined.add(community.id));
    try {
      await services.communities.join(community.id);
      widget.onJoined();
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
    return Column(
      children: [
        Padding(
          padding: const EdgeInsetsDirectional.fromSTEB(Space.x24, Space.x16, Space.x24, 0),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(l10n.onboardingCommunitiesTitle, style: Theme.of(context).textTheme.titleLarge),
              const SizedBox(height: Space.x8),
              Text(l10n.onboardingCommunitiesBody, style: TextStyle(color: colors.textMuted, height: 1.45)),
            ],
          ),
        ),
        Expanded(
          child: _loading
              ? const LoadingState()
              : _communities.isEmpty
                  ? EmptyStateView(
                      title: l10n.onboardingNothingToSuggest,
                      message: l10n.onboardingCommunitiesEmpty,
                      icon: Icons.groups_outlined,
                    )
                  : ListView(
                      padding: const EdgeInsets.symmetric(vertical: Space.x16),
                      children: [
                        for (final community in _communities)
                          ListTile(
                            leading: Container(
                              width: 40,
                              height: 40,
                              alignment: Alignment.center,
                              decoration: BoxDecoration(color: colors.surfaceSunken, shape: BoxShape.circle),
                              child: Icon(Icons.groups_outlined, size: 19, color: colors.textMuted),
                            ),
                            title: Text(
                              community.name,
                              style: const TextStyle(fontSize: 14, fontWeight: FontWeight.w600),
                            ),
                            subtitle: Text(
                              l10n.countMembers(community.memberCount),
                              style: TextStyle(color: colors.textMuted, fontSize: 12),
                            ),
                            trailing: _joined.contains(community.id)
                                ? Icon(Icons.check, color: colors.success, semanticLabel: l10n.onboardingJoined)
                                : OutlinedButton(
                                    onPressed: () => _join(community),
                                    style: OutlinedButton.styleFrom(
                                      minimumSize: const Size(0, kTapTarget),
                                      padding: const EdgeInsets.symmetric(horizontal: Space.x12),
                                      textStyle: const TextStyle(fontSize: 13),
                                    ),
                                    child: Text(l10n.actionJoin),
                                  ),
                          ),
                      ],
                    ),
        ),
        SafeArea(
          child: Padding(
            padding: const EdgeInsetsDirectional.fromSTEB(Space.x24, Space.x8, Space.x24, Space.x8),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                FilledButton(
                  onPressed: _joined.isEmpty ? null : widget.onNext,
                  child: Text(l10n.actionNext),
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

/// The last step: what happens next, and the way into the feed. The one step that is not skippable,
/// because leaving it is the same as finishing.
class _DoneStep extends StatelessWidget {
  const _DoneStep({required this.onDone});

  final VoidCallback onDone;

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    return Padding(
      padding: const EdgeInsets.all(Space.x24),
      child: Column(
        children: [
          const Spacer(),
          Icon(Icons.check_circle_outline, size: 56, color: colors.success),
          const SizedBox(height: Space.x16),
          Semantics(
            header: true,
            child: Text(
              l10n.onboardingDoneTitle,
              textAlign: TextAlign.center,
              style: Theme.of(context).textTheme.titleLarge,
            ),
          ),
          const SizedBox(height: Space.x8),
          Text(
            l10n.onboardingDoneBody,
            textAlign: TextAlign.center,
            style: TextStyle(color: colors.textMuted, height: 1.45),
          ),
          const Spacer(),
          SizedBox(
            width: double.infinity,
            child: FilledButton(
              key: const Key('onboarding-done'),
              onPressed: onDone,
              child: Text(l10n.onboardingGoToFeed),
            ),
          ),
        ],
      ),
    );
  }
}

class _PrivacyStep extends StatefulWidget {
  const _PrivacyStep({required this.onNext});

  final VoidCallback onNext;

  @override
  State<_PrivacyStep> createState() => _PrivacyStepState();
}

class _PrivacyStepState extends State<_PrivacyStep> {
  static const _key = 'privacy.content.default_post_audience';
  Audience? _audience;
  PrivacySetting? _setting;
  bool _saving = false;
  bool _loading = true;
  late final Services _services;
  late final String? _owner;
  late final int _session;
  StreamSubscription<void>? _scopeChanges;
  bool _retired = false;

  bool get _ownsScope => !_retired && _owner != null &&
      _owner == _services.session.profileCacheOwner &&
      _session == _services.api.sessionGeneration;

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _owner = _services.session.profileCacheOwner;
    _session = _services.api.sessionGeneration;
    _services.session.addListener(_retireScope);
    _scopeChanges = _services.api.credentialEpochChanges.listen((_) => _retireScope());
    _load();
  }

  @override
  void dispose() {
    _scopeChanges?.cancel();
    _services.session.removeListener(_retireScope);
    super.dispose();
  }

  void _retireScope() {
    if (!mounted || _retired || _ownsScope) return;
    _retired = true;
    setState(() {
      _setting = null;
      _audience = null;
      _loading = false;
      _saving = false;
    });
  }

  void _adopt(PrivacySetting? setting) {
    _setting = setting?.canEdit == true ? setting : null;
    _audience = null;
    if (_setting != null) {
      for (final audience in Audience.values) {
        if (audience != Audience.custom && audience.wire == _setting!.value &&
            _setting!.options.contains(audience.wire)) {
          _audience = audience;
        }
      }
    }
  }

  Future<void> _load() async {
    if (!_ownsScope) return;
    setState(() => _loading = true);
    try {
      final settings = await _services.account.privacySettings();
      if (!mounted || !_ownsScope) return;
      final setting = settings.byKey(_key);
      setState(() {
        _adopt(setting?.lockedFor(minor: settings.minor) == true ? null : setting);
        _loading = false;
      });
    } catch (_) {
      if (mounted && _ownsScope) {
        setState(() {
          _setting = null;
          _audience = null;
          _loading = false;
        });
      }
    }
  }

  Future<void> _save() async {
    final setting = _setting;
    final audience = _audience;
    if (!_ownsScope || _saving || setting == null || audience == null ||
        !setting.options.contains(audience.wire)) {
      return;
    }
    // Accepting the already-confirmed default does not force an explicit setting.
    if (setting.value == audience.wire) {
      widget.onNext();
      return;
    }
    setState(() => _saving = true);
    try {
      final updated = await _services.account.updatePrivacy({_key: audience.wire});
      if (!mounted || !_ownsScope) return;
      final actual = updated.byKey(_key);
      if (actual == null || !actual.canEdit) throw const FormatException('Privacy change unconfirmed.');
      setState(() {
        _adopt(actual);
        _saving = false;
      });
      if (actual.value != audience.wire) {
        final words = L10n.of(context);
        showMessage(context, words.privacyScreenFloored(audienceLabelOf(words, actual.value)));
        return;
      }
      widget.onNext();
    } catch (error) {
      if (mounted && _ownsScope) {
        setState(() => _saving = false);
        showMessage(context, describeError(error), isError: true);
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final setting = _setting;
    return Padding(
      padding: const EdgeInsets.all(Space.x24),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          const SizedBox(height: Space.x16),
          Text(l10n.onboardingPrivacyTitle, style: Theme.of(context).textTheme.titleLarge),
          const SizedBox(height: Space.x8),
          Text(l10n.onboardingPrivacyBody, style: TextStyle(color: colors.textMuted, height: 1.45)),
          const SizedBox(height: Space.x20),
          Expanded(
            child: _loading
                ? const LoadingState()
                : setting == null
                    ? EmptyStateView(
                      title: l10n.privacyScreenUnavailableTitle,
                      message: l10n.privacyScreenUnavailableBody,
                      action: _ownsScope ? TextButton(onPressed: _load, child: Text(l10n.actionRetry)) : null,
                    )
                    : RadioGroup<Audience>(
                      groupValue: _audience,
                      onChanged: (next) {
                        if (_saving || !_ownsScope || next == null || !setting.options.contains(next.wire)) return;
                        setState(() => _audience = next);
                      },
                      child: ListView(children: [
                        for (final value in Audience.values)
                          if (value != Audience.custom && setting.options.contains(value.wire))
                            RadioListTile<Audience>(
                              value:value,
                              enabled: !_saving && _ownsScope,
                              title:Text(audienceLabelOf(l10n,value.wire)),
                              subtitle:Text(audienceDescriptionOf(l10n,value)),
                              contentPadding:EdgeInsets.zero,
                            ),
                      ]),
                    ),
          ),
          FilledButton(
            onPressed: !_ownsScope || _saving || _loading || _audience == null ? null : _save,
            child: _saving
                ? const SizedBox(width:18,height:18,child:CircularProgressIndicator(strokeWidth:2,color:Colors.white))
                : Text(l10n.actionNext),
          ),
        ],
      ),
    );
  }
}

class _NotNow extends StatelessWidget {
  const _NotNow({required this.onPressed});

  final VoidCallback? onPressed;

  @override
  Widget build(BuildContext context) => TextButton(
        onPressed: onPressed,
        style: TextButton.styleFrom(minimumSize: const Size.fromHeight(48)),
        child: Text(L10n.of(context).onboardingNotNow),
      );
}

/// A profile photo: pick, upload straight to storage, then `PATCH /users/me/profile {avatarMediaId}`.
///
/// Next is only offered once the photo has actually been set, and "Not now" is always there. A failed
/// upload keeps the chosen image on screen with a retry, rather than silently moving on without it.
class _PhotoStep extends StatefulWidget {
  const _PhotoStep({required this.onNext, required this.onSkip});

  final VoidCallback onNext;
  final VoidCallback onSkip;

  @override
  State<_PhotoStep> createState() => _PhotoStepState();
}

class _PhotoStepState extends State<_PhotoStep> {
  Uint8List? _bytes;
  String _contentType = 'image/jpeg';
  UploadPhase? _phase;
  double _fraction = 0;
  String? _error;
  bool _applied = false;
  StreamSubscription<UploadProgress>? _upload;

  bool get _busy => _phase != null && _error == null && !_applied;

  @override
  void dispose() {
    _upload?.cancel();
    super.dispose();
  }

  Future<void> _choose() async {
    final l10n = L10n.of(context);
    final config = NexoraScope.of(context).config.config;
    final XFile? file;
    try {
      // Resized on pick: an avatar is shown at 52 dp, and a 12-megapixel original is the upload budget
      // spent on pixels nobody will see. Re-encoding to JPEG is fine for a still profile photo.
      file = await ImagePicker().pickImage(source: ImageSource.gallery, maxWidth: 1024, maxHeight: 1024);
    } catch (_) {
      if (mounted) showMessage(context, l10n.composerCantOpenPhotos, isError: true);
      return;
    }
    if (file == null || !mounted) return;
    final bytes = await file.readAsBytes();
    if (!mounted) return;
    final type = file.mimeType ?? 'image/jpeg';
    if (!config.allowedImageTypes.contains(type)) {
      showMessage(context, l10n.composerUnsupportedType, isError: true);
      return;
    }
    if (bytes.length > config.maxImageBytes) {
      showMessage(context, l10n.composerImageTooLarge((config.maxImageBytes / (1024 * 1024)).round()),
          isError: true);
      return;
    }
    setState(() {
      _bytes = bytes;
      _contentType = type;
      _applied = false;
    });
    _start();
  }

  void _start() {
    final bytes = _bytes;
    if (bytes == null) return;
    final services = NexoraScope.of(context);
    _upload?.cancel();
    setState(() {
      _phase = UploadPhase.requestingTicket;
      _fraction = 0;
      _error = null;
    });
    var applying = false;
    _upload = services.media.upload(bytes: bytes, contentType: _contentType).listen((progress) async {
      if (!mounted) return;
      setState(() {
        _phase = progress.phase;
        _fraction = progress.fraction;
        _error = progress.phase == UploadPhase.failed ? (progress.error ?? '') : null;
      });
      final uploaded = progress.phase == UploadPhase.processing || progress.phase == UploadPhase.ready;
      final assetId = progress.assetId;
      if (!uploaded || assetId == null || applying) return;
      applying = true;
      try {
        await services.profiles.updateOwn(avatarMediaId: assetId);
        await services.session.refreshProfile();
        if (mounted) setState(() => _applied = true);
      } catch (error) {
        if (mounted) setState(() => _error = describeError(error));
      }
    });
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final me = NexoraScope.of(context).session.me;
    final bytes = _bytes;
    final phase = _phase;

    return Padding(
      padding: const EdgeInsets.all(Space.x24),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          const SizedBox(height: Space.x16),
          Text(l10n.onboardingPhotoTitle, style: Theme.of(context).textTheme.titleLarge),
          const SizedBox(height: Space.x8),
          Text(l10n.onboardingPhotoBody, style: TextStyle(color: colors.textMuted, height: 1.45)),
          const SizedBox(height: Space.x32),
          Center(
            child: Semantics(
              image: true,
              label: bytes == null ? l10n.onboardingPhotoNone : l10n.onboardingPhotoChosen,
              child: bytes == null
                  ? Avatar(label: me?.title ?? '', seed: me?.userId, size: 112)
                  : ClipOval(
                      child: Image.memory(bytes, width: 112, height: 112, fit: BoxFit.cover),
                    ),
            ),
          ),
          const SizedBox(height: Space.x16),
          if (phase != null && !_applied)
            UploadProgressRow(
              label: _error != null
                  ? l10n.composerUploadFailed
                  : phase == UploadPhase.processing || phase == UploadPhase.ready
                      ? l10n.onboardingPhotoApplying
                      : l10n.composerUploading,
              fraction: _fraction,
              error: _error == null ? null : (_error!.isEmpty ? l10n.composerUploadFailed : _error),
              onRetry: _error != null ? _start : null,
            )
          else if (_applied)
            Row(
              mainAxisAlignment: MainAxisAlignment.center,
              children: [
                Icon(Icons.check_circle_outline, color: colors.success, size: 18),
                const SizedBox(width: Space.x6),
                Text(l10n.onboardingPhotoSet, style: TextStyle(color: colors.success)),
              ],
            ),
          const Spacer(),
          if (_applied)
            FilledButton(onPressed: widget.onNext, child: Text(l10n.actionNext))
          else
            FilledButton.icon(
              onPressed: _busy ? null : _choose,
              icon: const Icon(Icons.photo_library_outlined),
              label: Text(bytes == null ? l10n.onboardingPhotoChoose : l10n.onboardingPhotoChooseAnother),
            ),
          if (!_applied) _NotNow(onPressed: widget.onSkip),
        ],
      ),
    );
  }
}

/// Notifications: what Nexora will send, the choice of which, and only *then* the OS permission prompt.
///
/// The order is the point. A cold iOS prompt at first launch is the one most people refuse, and a refusal
/// cannot be asked again — so the prompt only appears after the person has read what it is for and tapped
/// "Turn on", and never on "Not now". The category switches are real preference writes, and the server's
/// `pushAvailable` decides whether push is mentioned at all.
class _NotificationsStep extends StatefulWidget {
  const _NotificationsStep({required this.onNext, required this.onSkip});

  final VoidCallback onNext;
  final VoidCallback onSkip;

  @override
  State<_NotificationsStep> createState() => _NotificationsStepState();
}

/// The categories offered here — the ones people most often want on their lock screen. Everything else
/// is in Settings → Notifications with its server default.
const _onboardingCategories = ['MESSAGE', 'REPLY', 'MENTION', 'FOLLOW'];

class _NotificationsStepState extends State<_NotificationsStep> {
  NotificationPreferences? _preferences;
  final Map<String, bool> _choices = {};
  bool _working = false;
  bool _loaded = false;
  late final Services _services;
  late final String? _owner;
  late final int _session;
  StreamSubscription<void>? _scopeChanges;
  bool _retired = false;

  bool get _ownsScope => !_retired && _owner != null &&
      _owner == _services.session.profileCacheOwner &&
      _session == _services.api.sessionGeneration;

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _owner = _services.session.profileCacheOwner;
    _session = _services.api.sessionGeneration;
    _services.session.addListener(_retireScope);
    _scopeChanges = _services.api.credentialEpochChanges.listen((_) => _retireScope());
    _load();
  }

  @override
  void dispose() {
    _scopeChanges?.cancel();
    _services.session.removeListener(_retireScope);
    super.dispose();
  }

  void _retireScope() {
    if (!mounted || _retired || _ownsScope) return;
    _retired = true;
    setState(() {
      _preferences = null;
      _choices.clear();
      _working = false;
      _loaded = true;
    });
  }

  Future<void> _load() async {
    if (!_ownsScope) return;
    try {
      final preferences = await _services.account.notificationPreferencesForSettings();
      if (!mounted || !_ownsScope) return;
      setState(() {
        _preferences = preferences;
        for (final category in preferences.categories) {
          if (_onboardingCategories.contains(category.category)) {
            _choices[category.category] = category.push || category.inApp;
          }
        }
        _loaded = true;
      });
    } catch (_) {
      // Without preferences the step still explains and can still ask for permission.
      if (mounted && _ownsScope) setState(() => _loaded = true);
    }
  }

  bool get _pushPossible => Environment.pushConfigured && _preferences?.pushAvailable == true;

  Future<void> _turnOn() async {
    if (!_ownsScope || _working) return;
    final l10n = L10n.of(context);
    final choices = Map<String, bool>.of(_choices);
    setState(() => _working = true);
    try {
      if (_preferences != null && choices.isNotEmpty) {
        final fresh = await _services.account.notificationPreferencesForSettings();
        if (!mounted || !_ownsScope) return;
        final canPromptPush = Environment.pushConfigured && fresh.pushAvailable;
        final changes = {
          for (final category in fresh.categories)
            if (choices.containsKey(category.category))
              category.category: {
                'inApp': choices[category.category]!,
                'push': canPromptPush ? choices[category.category]! : category.push,
                'email': category.email,
              },
        };
        if (changes.isNotEmpty) {
          final updated = await _services.account.updateNotificationPreferences(categories: changes);
          if (!mounted || !_ownsScope) return;
          final actual = {for (final category in updated.categories) category.category: category};
          for (final entry in changes.entries) {
            final category = actual[entry.key];
            if (category == null || category.inApp != entry.value['inApp'] ||
                category.push != entry.value['push'] || category.email != entry.value['email']) {
              throw const FormatException('Notification preferences unconfirmed.');
            }
          }
          setState(() => _preferences = updated);
        } else {
          setState(() => _preferences = fresh);
        }
      }
    } catch (error) {
      if (mounted && _ownsScope) {
        setState(() => _working = false);
        showMessage(context, describeError(error), isError: true);
      }
      return;
    }
    if (!mounted || !_ownsScope) return;
    // Only after a current exact preference receipt and the explicit tap
    // may this build request optional OS permission.
    final canPrompt = _pushPossible;
    final granted = canPrompt ? await _services.push.register(prompt: true) : false;
    if (!mounted || !_ownsScope) return;
    setState(() => _working = false);
    if (canPrompt) {
      showMessage(context, granted ? l10n.onboardingNotificationsOn : l10n.onboardingNotificationsDeclined);
    }
    widget.onNext();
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
          Text(l10n.onboardingNotificationsTitle, style: Theme.of(context).textTheme.titleLarge),
          const SizedBox(height: Space.x8),
          Text(
            _pushPossible ? l10n.onboardingNotificationsBody : l10n.onboardingNotificationsInAppOnly,
            style: TextStyle(color: colors.textMuted, height: 1.45),
          ),
          const SizedBox(height: Space.x16),
          Expanded(
            child: !_loaded
                ? const LoadingState()
                : ListView(
                    children: [
                      for (final entry in _choices.entries)
                        SwitchListTile(
                          value: entry.value,
                          contentPadding: EdgeInsets.zero,
                          title: Text(notificationCategoryLabel(l10n, entry.key)),
                          onChanged: !_ownsScope || _working
                              ? null
                              : (value) => setState(() => _choices[entry.key] = value),
                        ),
                      if (_pushPossible)
                        Padding(
                          padding: const EdgeInsetsDirectional.only(top: Space.x12),
                          child: Row(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Icon(Icons.info_outline, size: 16, color: colors.textSubtle),
                              const SizedBox(width: Space.x8),
                              Expanded(
                                child: Text(
                                  l10n.onboardingNotificationsPromptNext(Brand.name),
                                  style: TextStyle(color: colors.textSubtle, fontSize: 12, height: 1.4),
                                ),
                              ),
                            ],
                          ),
                        ),
                    ],
                  ),
          ),
          FilledButton(
            onPressed: !_ownsScope || _working ? null : _turnOn,
            child: _working
                ? const SizedBox(
                    width: 18,
                    height: 18,
                    child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white),
                  )
                : Text(_pushPossible ? l10n.onboardingNotificationsTurnOn : l10n.actionNext),
          ),
          _NotNow(onPressed: !_ownsScope || _working ? null : widget.onSkip),
        ],
      ),
    );
  }
}
