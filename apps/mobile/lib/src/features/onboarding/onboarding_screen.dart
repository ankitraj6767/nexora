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
import '../../models/search.dart';
import '../../models/profile.dart';
import '../../models/media.dart';
import '../../models/settings.dart';
import '../../models/user_summary.dart';
import '../../services/media_service.dart';
import '../../services/onboarding_service.dart';
import '../../services/services.dart';
import '../../services/session_controller.dart';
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
import 'onboarding_communities_step.dart';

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
  const OnboardingScreen({super.key, this.photoPicker});

  /// Optional gallery adapter for deterministic native onboarding host tests.
  final Future<XFile?> Function()? photoPicker;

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
  bool _profileMutationPending = false;
  bool _wizardRetired = false;
  StreamSubscription<void>? _wizardScopeChanges;
  late final Services _services;
  late final OnboardingService _onboarding;
  late final int _ownerGeneration;
  late final String? _owner;

  bool get _owns =>
      mounted &&
      !_wizardRetired &&
      _owner != null &&
      _services.api.hasSession &&
      _services.session.isValidated &&
      _services.session.status == AuthStatus.signedIn &&
      _services.session.me?.userId == _owner &&
      _services.session.profileCacheOwner == _owner &&
      _services.api.sessionGeneration == _ownerGeneration;

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _onboarding = OnboardingService(_services.api);
    _owner = _services.session.profileCacheOwner;
    _ownerGeneration = _services.api.sessionGeneration;
    _services.session.addListener(_wizardScopeChanged);
    _wizardScopeChanges = _services.api.credentialEpochChanges.listen(
      (_) => _wizardScopeChanged(),
    );
    _record('onboarding_step_viewed');
    _initialize();
  }

  void _wizardScopeChanged() {
    if (!mounted || _wizardRetired || _owns) return;
    // The registration's wizard belongs to the original account. Even an
    // offstage preloaded child must never remain a private form for another.
    setState(() {
      _wizardRetired = true;
      _syncing = false;
      _profileMutationPending = false;
    });
  }

  void _setProfileMutationPending(OnboardingStep step, bool value) {
    if (mounted &&
        _owns &&
        !_finished &&
        _progress.current == step &&
        _profileMutationPending != value) {
      setState(() => _profileMutationPending = value);
    }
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
    _services.session.removeListener(_wizardScopeChanged);
    _wizardScopeChanges?.cancel();
    _controller.dispose();
    super.dispose();
  }

  void _record(String name) {
    if (_owns) {
      _services.analytics.record(name, properties: _progress.stepProperties());
    }
  }

  /// The current step was done.
  Future<void> _next() => _decide(skipped: false);

  /// The current step was left without doing it — "Not now" or the app bar's Skip.
  Future<void> _skip() => _decide(skipped: true);

  Future<void> _decide({required bool skipped}) async {
    if (!_owns ||
        _finished ||
        _syncing ||
        (skipped &&
            (!_progress.current.skippable || _profileMutationPending))) {
      return;
    }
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
        if (mounted && _owns) {
          showMessage(context, describeError(error), isError: true);
        }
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
        if (receipt.state != 'COMPLETED') {
          throw const FormatException(
            'Onboarding completion was not confirmed.',
          );
        }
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
        if (mounted && _owns) {
          showMessage(context, describeError(error), isError: true);
        }
        return;
      } finally {
        if (_owns && !_finished) setState(() => _syncing = false);
      }
    }
    if (!_owns || _finished) return;
    if (reportCompletion) {
      _services.analytics.record(
        'onboarding_completed',
        properties: _progress.completedProperties(),
      );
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
    await _services.session.dismissOnboarding();
    if (mounted && _owns) context.go('/feed');
  }

  Widget _stepFor(OnboardingStep step) {
    final notNow = _NotNow(onPressed: _skip);
    return switch (step) {
      OnboardingStep.welcome => _WelcomeStep(onNext: _next, onLeave: _leave),
      OnboardingStep.displayName => _OnboardingProfileTextStep(
        mode: _ProfileTextMode.name,
        active: _progress.current == OnboardingStep.displayName && !_syncing,
        scopeCurrent: () =>
            _owns &&
            !_finished &&
            !_syncing &&
            _progress.current == OnboardingStep.displayName,
        onAttempting: (value) =>
            _setProfileMutationPending(OnboardingStep.displayName, value),
        onNext: _next,
        onSkip: _skip,
      ),
      OnboardingStep.photo => _PhotoStep(
        active: _progress.current == OnboardingStep.photo && !_syncing,
        scopeCurrent: () =>
            _owns &&
            !_finished &&
            !_syncing &&
            _progress.current == OnboardingStep.photo,
        onAttempting: (value) =>
            _setProfileMutationPending(OnboardingStep.photo, value),
        onNext: _next,
        onSkip: _skip,
        photoPicker: widget.photoPicker,
      ),
      OnboardingStep.handle => _HandleStep(
        active: _progress.current == OnboardingStep.handle && !_syncing,
        scopeCurrent: () =>
            _owns &&
            !_finished &&
            !_syncing &&
            _progress.current == OnboardingStep.handle,
        onAttempting: (value) =>
            _setProfileMutationPending(OnboardingStep.handle, value),
        onNext: _next,
        onSkip: _skip,
      ),
      OnboardingStep.profile => _OnboardingProfileTextStep(
        mode: _ProfileTextMode.details,
        active: _progress.current == OnboardingStep.profile && !_syncing,
        scopeCurrent: () =>
            _owns &&
            !_finished &&
            !_syncing &&
            _progress.current == OnboardingStep.profile,
        onAttempting: (value) =>
            _setProfileMutationPending(OnboardingStep.profile, value),
        onNext: _next,
        onSkip: _skip,
      ),
      OnboardingStep.interests => OnboardingInterestsStep(
        onNext: _next,
        skip: notNow,
      ),
      OnboardingStep.languages => _LanguagesStep(onNext: _next, skip: notNow),
      OnboardingStep.people => _PeopleStep(
        onNext: _next,
        onFollowed: () => _progress.connectionsMade += 1,
      ),
      OnboardingStep.communities => OnboardingCommunitiesStep(
        active: _progress.current == OnboardingStep.communities,
        scopeCurrent: () =>
            _owns &&
            !_finished &&
            _progress.current == OnboardingStep.communities,
        onNext: _next,
        skip: notNow,
        onJoined: () {
          if (_owns &&
              !_finished &&
              _progress.current == OnboardingStep.communities) {
            _progress.communitiesJoined += 1;
          }
        },
      ),
      OnboardingStep.notifications => _NotificationsStep(
        onNext: _next,
        onSkip: _skip,
      ),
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
    if (!_owns) {
      return Scaffold(
        body: EmptyStateView(
          title: l10n.editProfileScopeUnavailable,
          message: l10n.editProfileScopeUnavailableBody,
        ),
      );
    }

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
              onPressed: _syncing || _profileMutationPending ? null : _skip,
              child: Text(l10n.actionSkip),
            ),
        ],
      ),
      body: Column(
        children: [
          if (_syncing) const LinearProgressIndicator(),
          Expanded(
            child: PageView(
              controller: _controller,
              physics: const NeverScrollableScrollPhysics(),
              children: [for (final step in steps) _stepFor(step)],
            ),
          ),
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
            child: FilledButton(
              onPressed: onNext,
              child: Text(l10n.actionNext),
            ),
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
enum _ProfileTextMode { name, details }

/// Current-owner optional onboarding text. An empty optional step is an
/// explicit Skip, while Next requires either an exact existing current
/// value or the exact native self-profile mutation receipt.
class _OnboardingProfileTextStep extends StatefulWidget {
  const _OnboardingProfileTextStep({
    required this.mode,
    required this.active,
    required this.scopeCurrent,
    required this.onAttempting,
    required this.onNext,
    required this.onSkip,
  });
  final _ProfileTextMode mode;
  final bool active;
  final bool Function() scopeCurrent;
  final ValueChanged<bool> onAttempting;
  final VoidCallback onNext, onSkip;
  @override
  State<_OnboardingProfileTextStep> createState() =>
      _OnboardingProfileTextStepState();
}

class _OnboardingProfileTextStepState
    extends State<_OnboardingProfileTextStep> {
  final _name = TextEditingController(),
      _bio = TextEditingController(),
      _location = TextEditingController();
  late final Services _services;
  late final String? _owner;
  late final int _session;
  late int _epoch;
  StreamSubscription<void>? _credentials;
  int _operation = 0;
  bool _retired = false,
      _preparing = false,
      _saving = false,
      _attempted = false,
      _review = false;
  Profile? _baseline;
  String? _error;
  bool get _nameMode => widget.mode == _ProfileTextMode.name;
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
  bool get _active => _owns && widget.active && widget.scopeCurrent();
  bool _current(int operation) => _active && operation == _operation;
  bool get _editable =>
      _active && !_saving && !_preparing && !_review && _baseline != null;

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _owner = _actor;
    _session = _services.api.sessionGeneration;
    _epoch = _services.api.credentialEpoch;
    _services.session.addListener(_sync);
    _credentials = _services.api.credentialEpochChanges.listen((_) => _sync());
    if (_active) _prepare();
  }

  @override
  void didUpdateWidget(_OnboardingProfileTextStep oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.active && !widget.active) {
      _reset();
      return;
    }
    if (!oldWidget.active && widget.active && _active) _prepare();
  }

  void _reset() {
    final pending = _attempted && _saving;
    _operation++;
    _name.clear();
    _bio.clear();
    _location.clear();
    _baseline = null;
    _error = null;
    _preparing = false;
    _saving = false;
    _attempted = false;
    _review = false;
    if (pending) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) widget.onAttempting(false);
      });
    }
  }

  void _sync() {
    if (!mounted || _retired) return;
    if (_actor != _owner || _session != _services.api.sessionGeneration) {
      _reset();
      setState(() => _retired = true);
      return;
    }
    final epoch = _services.api.credentialEpoch;
    if (epoch != _epoch) {
      _epoch = epoch;
      _reset();
      setState(() {});
      if (_active) _prepare();
    }
  }

  @override
  void dispose() {
    _services.session.removeListener(_sync);
    _credentials?.cancel();
    _name.dispose();
    _bio.dispose();
    _location.dispose();
    super.dispose();
  }

  bool _adopt(Profile profile, int operation) {
    final owner = _owner;
    return owner != null &&
        _current(operation) &&
        _services.session.adoptOwnProfileReceipt(
          profile,
          owner: owner,
          generation: _session,
          epoch: _epoch,
        ) &&
        _current(operation);
  }

  Future<void> _prepare() async {
    if (!_active) return;
    _reset();
    final operation = _operation;
    setState(() => _preparing = true);
    try {
      final profile = await _services.profiles.ownExact(_owner!);
      if (!_current(operation) || !_adopt(profile, operation)) return;
      setState(() {
        _baseline = profile;
        _name.text = profile.displayName ?? '';
        _bio.text = profile.bio ?? '';
        _location.text = profile.locationText ?? '';
      });
    } catch (_) {
      if (_current(operation)) {
        setState(() => _error = L10n.of(context).editProfileReviewChanged);
      }
    } finally {
      if (_current(operation)) setState(() => _preparing = false);
    }
  }

  Map<String, Object?> _changes(Profile profile) {
    if (_nameMode) {
      return _name.text.trim() == (profile.displayName ?? '')
          ? {}
          : {'displayName': _name.text.trim()};
    }
    return {
      if (_bio.text.trim() != (profile.bio ?? '')) 'bio': _bio.text.trim(),
      if (_location.text.trim() != (profile.locationText ?? ''))
        'locationText': _location.text.trim(),
    };
  }

  bool get _hasDetails {
    final profile = _baseline;
    return _bio.text.trim().isNotEmpty ||
        _location.text.trim().isNotEmpty ||
        (profile != null && _changes(profile).isNotEmpty);
  }

  void _changed() {
    if (!_editable) return;
    setState(() => _error = null);
  }

  void _skip() {
    if (!_active || (_attempted && _saving)) return;
    _reset();
    widget.onSkip();
  }

  Future<void> _save() async {
    final baseline = _baseline, owner = _owner;
    if (!_editable ||
        baseline == null ||
        owner == null ||
        (!_nameMode && !_hasDetails)) {
      return;
    }
    final l = L10n.of(context),
        max = _services.config.config.displayNameMaxChars;
    if (_nameMode) {
      final name = _name.text.trim();
      final problem = name.isEmpty
          ? l.editProfileDisplayNameBlank
          : name.runes.length > max
          ? l.editProfileDisplayNameTooLong(max)
          : null;
      if (problem != null) {
        setState(() => _error = problem);
        return;
      }
    }
    final changes = Map<String, Object?>.unmodifiable(_changes(baseline)),
        operation = _operation;
    setState(() {
      _saving = true;
      _error = null;
      _attempted = false;
    });
    try {
      final fresh = await _services.profiles.ownExact(owner);
      if (!_current(operation)) return;
      final before = baseline.toJson(), now = fresh.toJson();
      final fields = changes.isEmpty
          ? (_nameMode ? const ['displayName'] : const ['bio', 'locationText'])
          : changes.keys;
      if (fields.any((key) => before[key] != now[key])) {
        if (_adopt(fresh, operation)) {
          setState(() {
            _review = true;
            _error = l.editProfileReviewChanged;
          });
        }
        return;
      }
      Profile receipt = fresh;
      if (changes.isNotEmpty) {
        _attempted = true;
        widget.onAttempting(true);
        receipt = await _services.profiles.updateOwnExact(owner, changes);
        if (!_current(operation)) return;
      }
      if (!_adopt(receipt, operation)) return;
      if (_attempted) widget.onAttempting(false);
      setState(() => _saving = false);
      if (_current(operation)) widget.onNext();
    } on ApiException catch (error) {
      if (!_current(operation)) return;
      if (_attempted) widget.onAttempting(false);
      if (_attempted &&
          error.status == 400 &&
          error.code == 'VALIDATION_FAILED') {
        final code = error.fieldCode('displayName');
        setState(() {
          _attempted = false;
          _error = switch (code) {
            'BLANK' => l.editProfileDisplayNameBlank,
            'TOO_LONG' => l.editProfileDisplayNameTooLong(max),
            'INVALID_CHARACTERS' => l.editProfileDisplayNameInvalid,
            _ => error.fieldMessage('displayName') ?? error.message,
          };
        });
      } else {
        setState(() {
          _review = true;
          _error = _attempted
              ? l.editProfileReviewUnknown
              : l.editProfileReviewChanged;
        });
      }
    } catch (_) {
      if (!_current(operation)) return;
      if (_attempted) widget.onAttempting(false);
      setState(() {
        _review = true;
        _error = _attempted
            ? l.editProfileReviewUnknown
            : l.editProfileReviewChanged;
      });
    } finally {
      if (_current(operation)) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = L10n.of(context),
        colors = context.colors,
        config = _services.config.config;
    if (!_owns) {
      return EmptyStateView(
        title: l.editProfileScopeUnavailable,
        message: l.editProfileScopeUnavailableBody,
      );
    }
    final profile = _baseline;
    return SingleChildScrollView(
      padding: const EdgeInsets.all(Space.x24),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          const SizedBox(height: Space.x16),
          Text(
            _nameMode ? l.onboardingNameTitle : l.onboardingProfileTitle,
            style: Theme.of(context).textTheme.titleLarge,
          ),
          const SizedBox(height: Space.x8),
          Text(
            _nameMode ? l.onboardingNameBody : l.onboardingProfileBody,
            style: TextStyle(color: colors.textMuted, height: 1.45),
          ),
          const SizedBox(height: Space.x24),
          if (_preparing)
            const LinearProgressIndicator()
          else if (_review || profile == null) ...[
            if (_error != null)
              Text(_error!, style: TextStyle(color: colors.textMuted)),
            OutlinedButton(
              onPressed: _active && !_saving ? _prepare : null,
              child: Text(l.editProfileReviewCurrent),
            ),
          ] else ...[
            if (!_nameMode)
              Row(
                children: [
                  Avatar(label: profile.title, seed: profile.userId, size: 52),
                  const SizedBox(width: Space.x12),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          profile.title,
                          style: const TextStyle(fontWeight: FontWeight.w600),
                        ),
                        if (profile.handle != null)
                          Text(
                            '@${profile.handle}',
                            style: TextStyle(
                              color: colors.textMuted,
                              fontSize: 12,
                            ),
                          ),
                      ],
                    ),
                  ),
                ],
              ),
            if (_nameMode)
              TextField(
                key: const Key('onboarding-display-name'),
                controller: _name,
                enabled: _editable,
                maxLength: config.displayNameMaxChars,
                textCapitalization: TextCapitalization.words,
                autofillHints: const [AutofillHints.name],
                decoration: InputDecoration(
                  labelText: l.editProfileDisplayName,
                  errorText: _error,
                ),
                onChanged: (_) => _changed(),
                onSubmitted: (_) => _save(),
              )
            else ...[
              const SizedBox(height: Space.x20),
              TextField(
                key: const Key('onboarding-profile-bio'),
                controller: _bio,
                maxLines: 3,
                maxLength: config.bioMaxChars,
                enabled: _editable,
                textCapitalization: TextCapitalization.sentences,
                decoration: InputDecoration(
                  labelText: l.editProfileBio,
                  alignLabelWithHint: true,
                ),
                onChanged: (_) => _changed(),
              ),
              const SizedBox(height: Space.x12),
              TextField(
                key: const Key('onboarding-profile-location'),
                controller: _location,
                maxLength: 100,
                enabled: _editable,
                decoration: InputDecoration(
                  labelText: l.editProfileLocation,
                  counterText: '',
                ),
                onChanged: (_) => _changed(),
              ),
              if (_error != null)
                Text(_error!, style: TextStyle(color: colors.danger)),
            ],
          ],
          const SizedBox(height: Space.x16),
          FilledButton(
            key: ValueKey(
              _nameMode ? 'onboarding-name-next' : 'onboarding-profile-next',
            ),
            onPressed: _editable && (_nameMode || _hasDetails) ? _save : null,
            child: _saving
                ? const SizedBox(
                    width: 18,
                    height: 18,
                    child: CircularProgressIndicator(
                      strokeWidth: 2,
                      color: Colors.white,
                    ),
                  )
                : Text(l.actionNext),
          ),
          _NotNow(
            onPressed: _active && !(_attempted && _saving) ? _skip : null,
          ),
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
    final device =
        (services.settings.locale ??
                WidgetsBinding.instance.platformDispatcher.locale)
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
    final chosen =
        (saved == null ? null : _closest(saved)) ??
        _closest(device) ??
        accountLocales.first.$1;
    setState(() {
      _saved = saved;
      _chosen = chosen;
      _storedReading = storedReading;
      _reading = storedReading.isNotEmpty
          ? storedReading
          : normaliseContentLanguages([chosen]);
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
      final hasScreens = L10n.supportedLocales.any(
        (locale) => locale.languageCode == language,
      );
      if (hasScreens && current.languageCode != language) {
        await services.settings.setLocale(Locale(language));
      }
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
          Text(
            l10n.onboardingLanguagesTitle,
            style: Theme.of(context).textTheme.titleLarge,
          ),
          const SizedBox(height: Space.x8),
          Text(
            l10n.onboardingLanguagesBody,
            style: TextStyle(color: colors.textMuted, height: 1.45),
          ),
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
                child: Text(
                  _error!,
                  style: TextStyle(color: colors.danger, fontSize: 13),
                ),
              ),
            ),
          FilledButton(
            key: const Key('onboarding-languages-next'),
            onPressed: _saving || _loading ? null : _save,
            child: _saving
                ? const SizedBox(
                    width: 18,
                    height: 18,
                    child: CircularProgressIndicator(
                      strokeWidth: 2,
                      color: Colors.white,
                    ),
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
  const _HandleStep({
    required this.onNext,
    required this.onSkip,
    required this.active,
    required this.scopeCurrent,
    required this.onAttempting,
  });

  final VoidCallback onNext;
  final VoidCallback onSkip;
  final bool active;
  final bool Function() scopeCurrent;
  final ValueChanged<bool> onAttempting;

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
          Text(
            l10n.onboardingHandleTitle,
            style: Theme.of(context).textTheme.titleLarge,
          ),
          const SizedBox(height: Space.x8),
          Text(
            l10n.onboardingHandleBody,
            style: TextStyle(color: colors.textMuted, height: 1.45),
          ),
          const SizedBox(height: Space.x24),
          HandleEditor(
            active: active,
            scopeCurrent: scopeCurrent,
            onAttempting: onAttempting,
            onChanged: (_) {
              if (scopeCurrent()) onNext();
            },
          ),
          const SizedBox(height: Space.x8),
          _NotNow(onPressed: onSkip),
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
    bool current() =>
        mounted &&
        _peopleOwner != null &&
        _peopleOwner == services.session.profileCacheOwner &&
        _peopleSession == services.api.sessionGeneration;
    if (!current()) return;
    final people = await services.discovery
        .people(limit: 12)
        .catchError((_) => <Recommendation>[]);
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
    bool current() =>
        mounted &&
        _peopleOwner != null &&
        _peopleOwner == services.session.profileCacheOwner &&
        _peopleSession == services.api.sessionGeneration;
    if (!current() ||
        !_people.contains(recommendation) ||
        _followBusy.contains(id) ||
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
        services.analytics.record(
          'follow_created',
          properties: {'targetUserId': id, 'source': 'onboarding'},
        );
      }
      // A failed ranking signal cannot undo an already confirmed follow.
      await services.discovery
          .acceptRecommendation(domain: recommendation.domain, candidateId: id)
          .catchError((_) {});
    } catch (error) {
      if (mounted && current()) {
        showMessage(context, describeError(error), isError: true);
      }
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
                l10n.onboardingPeopleTitle,
                style: Theme.of(context).textTheme.titleLarge,
              ),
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
                            style: const TextStyle(
                              fontSize: 14,
                              fontWeight: FontWeight.w600,
                            ),
                          ),
                          subtitle: Text(
                            recommendation.reason ?? l10n.discoverSuggested,
                            style: TextStyle(
                              color: colors.textMuted,
                              fontSize: 12,
                            ),
                          ),
                          trailing:
                              _followOutcomes[recommendation.candidateId] ==
                                  FollowOutcome.following
                              ? Icon(Icons.check, color: colors.success)
                              : _followOutcomes[recommendation.candidateId] ==
                                    FollowOutcome.pending
                              ? Text(l10n.actionRequested)
                              : OutlinedButton(
                                  onPressed:
                                      _followBusy.contains(
                                        recommendation.candidateId,
                                      )
                                      ? null
                                      : () => _follow(recommendation),
                                  style: OutlinedButton.styleFrom(
                                    minimumSize: const Size(0, 32),
                                    padding: const EdgeInsets.symmetric(
                                      horizontal: Space.x12,
                                    ),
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
              child: FilledButton(
                onPressed: widget.onNext,
                child: Text(l10n.actionNext),
              ),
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

  bool get _ownsScope =>
      !_retired &&
      _owner != null &&
      _owner == _services.session.profileCacheOwner &&
      _session == _services.api.sessionGeneration;

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _owner = _services.session.profileCacheOwner;
    _session = _services.api.sessionGeneration;
    _services.session.addListener(_retireScope);
    _scopeChanges = _services.api.credentialEpochChanges.listen(
      (_) => _retireScope(),
    );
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
        if (audience != Audience.custom &&
            audience.wire == _setting!.value &&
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
        _adopt(
          setting?.lockedFor(minor: settings.minor) == true ? null : setting,
        );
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
    if (!_ownsScope ||
        _saving ||
        setting == null ||
        audience == null ||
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
      final updated = await _services.account.updatePrivacy({
        _key: audience.wire,
      });
      if (!mounted || !_ownsScope) return;
      final actual = updated.byKey(_key);
      if (actual == null || !actual.canEdit) {
        throw const FormatException('Privacy change unconfirmed.');
      }
      setState(() {
        _adopt(actual);
        _saving = false;
      });
      if (actual.value != audience.wire) {
        final words = L10n.of(context);
        showMessage(
          context,
          words.privacyScreenFloored(audienceLabelOf(words, actual.value)),
        );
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
          Text(
            l10n.onboardingPrivacyTitle,
            style: Theme.of(context).textTheme.titleLarge,
          ),
          const SizedBox(height: Space.x8),
          Text(
            l10n.onboardingPrivacyBody,
            style: TextStyle(color: colors.textMuted, height: 1.45),
          ),
          const SizedBox(height: Space.x20),
          Expanded(
            child: _loading
                ? const LoadingState()
                : setting == null
                ? EmptyStateView(
                    title: l10n.privacyScreenUnavailableTitle,
                    message: l10n.privacyScreenUnavailableBody,
                    action: _ownsScope
                        ? TextButton(
                            onPressed: _load,
                            child: Text(l10n.actionRetry),
                          )
                        : null,
                  )
                : RadioGroup<Audience>(
                    groupValue: _audience,
                    onChanged: (next) {
                      if (_saving ||
                          !_ownsScope ||
                          next == null ||
                          !setting.options.contains(next.wire)) {
                        return;
                      }
                      setState(() => _audience = next);
                    },
                    child: ListView(
                      children: [
                        for (final value in Audience.values)
                          if (value != Audience.custom &&
                              setting.options.contains(value.wire))
                            RadioListTile<Audience>(
                              value: value,
                              enabled: !_saving && _ownsScope,
                              title: Text(audienceLabelOf(l10n, value.wire)),
                              subtitle: Text(
                                audienceDescriptionOf(l10n, value),
                              ),
                              contentPadding: EdgeInsets.zero,
                            ),
                      ],
                    ),
                  ),
          ),
          FilledButton(
            onPressed: !_ownsScope || _saving || _loading || _audience == null
                ? null
                : _save,
            child: _saving
                ? const SizedBox(
                    width: 18,
                    height: 18,
                    child: CircularProgressIndicator(
                      strokeWidth: 2,
                      color: Colors.white,
                    ),
                  )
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

/// A current registration's selected photo. A processing upload is not a
/// completed profile photo; only the exact own READY image and native
/// current self-profile receipt permit Next.
class _PhotoStep extends StatefulWidget {
  const _PhotoStep({
    required this.active,
    required this.scopeCurrent,
    required this.onAttempting,
    required this.onNext,
    required this.onSkip,
    this.photoPicker,
  });
  final bool active;
  final bool Function() scopeCurrent;
  final ValueChanged<bool> onAttempting;
  final VoidCallback onNext, onSkip;
  final Future<XFile?> Function()? photoPicker;
  @override
  State<_PhotoStep> createState() => _PhotoStepState();
}

class _PhotoStepState extends State<_PhotoStep> {
  late final Services _services;
  late final String? _owner;
  late final int _session;
  late int _epoch;
  StreamSubscription<void>? _credentials;
  StreamSubscription<UploadProgress>? _upload;
  int _operation = 0, _uploadSerial = 0;
  bool _retired = false,
      _preparing = false,
      _prepared = false,
      _picking = false,
      _checking = false,
      _finishedUpload = false,
      _terminalFailure = false,
      _attachAttempted = false,
      _reviewOnly = false,
      _applied = false;
  Uint8List? _bytes;
  String? _contentType, _assetId, _previousAssetId, _error;
  UploadPhase? _phase;
  double _fraction = 0;
  Profile? _profile;
  MediaAsset? _previewAsset;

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
      _owner == _actor &&
      _session == _services.api.sessionGeneration &&
      _epoch == _services.api.credentialEpoch;
  bool get _active => _owns && widget.active && widget.scopeCurrent();
  bool _current(int operation) => _active && operation == _operation;
  bool get _busy =>
      _preparing ||
      _picking ||
      _checking ||
      (_phase != null && !_finishedUpload && _error == null && !_applied);

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _owner = _actor;
    _session = _services.api.sessionGeneration;
    _epoch = _services.api.credentialEpoch;
    _services.session.addListener(_sync);
    _credentials = _services.api.credentialEpochChanges.listen((_) => _sync());
    if (_active) _prepare();
  }

  @override
  void didUpdateWidget(_PhotoStep oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.active && !widget.active) {
      _reset();
      return;
    }
    if (!oldWidget.active && widget.active && _active) _prepare();
  }

  void _reset() {
    final wasAttempting = _attachAttempted && _checking;
    _operation++;
    unawaited(_upload?.cancel());
    _upload = null;
    _bytes = null;
    _contentType = null;
    _assetId = null;
    _previousAssetId = null;
    _error = null;
    _phase = null;
    _fraction = 0;
    _profile = null;
    _previewAsset = null;
    _preparing = false;
    _prepared = false;
    _picking = false;
    _checking = false;
    _finishedUpload = false;
    _terminalFailure = false;
    _attachAttempted = false;
    _reviewOnly = false;
    _applied = false;
    if (wasAttempting) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) widget.onAttempting(false);
      });
    }
  }

  void _sync() {
    if (!mounted || _retired) return;
    final epoch = _services.api.credentialEpoch;
    if (_actor != _owner || _session != _services.api.sessionGeneration) {
      _reset();
      setState(() => _retired = true);
      return;
    }
    if (epoch != _epoch) {
      _epoch = epoch;
      _reset();
      setState(() {});
      if (_active) _prepare();
    }
  }

  @override
  void dispose() {
    _services.session.removeListener(_sync);
    _credentials?.cancel();
    _upload?.cancel();
    super.dispose();
  }

  bool _adopt(Profile profile, int operation) {
    final owner = _owner;
    return owner != null &&
        _current(operation) &&
        _services.session.adoptOwnProfileReceipt(
          profile,
          owner: owner,
          generation: _session,
          epoch: _epoch,
        ) &&
        _current(operation);
  }

  Future<void> _prepare() async {
    if (!_active) return;
    _reset();
    final operation = _operation, owner = _owner!;
    setState(() => _preparing = true);
    try {
      final profile = await _services.profiles.ownExact(owner);
      if (!_current(operation) || !_adopt(profile, operation)) return;
      setState(() {
        _profile = profile;
        _previousAssetId = profile.avatarMediaId;
        _prepared = true;
      });
      final existing = profile.avatarMediaId;
      if (existing != null) {
        try {
          final asset = await _services.media.readOwnProfileImageExact(
            existing,
          );
          if (_current(operation) && asset.isReady) {
            setState(() {
              _previewAsset = asset;
              _applied = true;
            });
          }
        } catch (_) {
          /* Existing photo readiness is not confirmed. Choosing or skipping remains available. */
        }
      }
    } catch (_) {
      if (_current(operation)) {
        setState(() => _error = L10n.of(context).editProfileReviewChanged);
      }
    } finally {
      if (_current(operation)) setState(() => _preparing = false);
    }
  }

  String? _mime(XFile file) {
    if (file.mimeType != null) return file.mimeType;
    final name = file.name.toLowerCase();
    if (name.endsWith('.jpg') || name.endsWith('.jpeg')) return 'image/jpeg';
    if (name.endsWith('.png')) return 'image/png';
    if (name.endsWith('.webp')) return 'image/webp';
    if (name.endsWith('.heic')) return 'image/heic';
    if (name.endsWith('.heif')) return 'image/heif';
    return null;
  }

  Future<void> _choose() async {
    if (!_active || !_prepared || _busy || _reviewOnly || _attachAttempted) {
      return;
    }
    final operation = ++_operation,
        l = L10n.of(context),
        config = _services.config.config;
    unawaited(_upload?.cancel());
    _upload = null;
    setState(() => _picking = true);
    try {
      final picker = widget.photoPicker;
      final file = picker != null
          ? await picker()
          : await ImagePicker().pickImage(
              source: ImageSource.gallery,
              maxWidth: 1024,
              maxHeight: 1024,
            );
      if (file == null || !mounted || !_current(operation)) return;
      final bytes = await file.readAsBytes();
      if (!mounted || !_current(operation)) return;
      final type = _mime(file);
      if (type == null ||
          !type.startsWith('image/') ||
          type == 'image/gif' ||
          !config.allowedImageTypes.contains(type) ||
          bytes.isEmpty) {
        showMessage(context, l.composerUnsupportedType, isError: true);
        return;
      }
      if (bytes.length > config.maxImageBytes) {
        showMessage(
          context,
          l.composerImageTooLarge(
            (config.maxImageBytes / (1024 * 1024)).round(),
          ),
          isError: true,
        );
        return;
      }
      setState(() {
        _bytes = bytes;
        _contentType = type;
        _assetId = null;
        _phase = null;
        _fraction = 0;
        _error = null;
        _applied = false;
        _terminalFailure = false;
        _finishedUpload = false;
      });
      _start();
    } catch (_) {
      if (mounted && _current(operation)) {
        showMessage(context, l.composerCantOpenPhotos, isError: true);
      }
    } finally {
      if (_current(operation)) setState(() => _picking = false);
    }
  }

  void _start() {
    final bytes = _bytes, type = _contentType;
    if (!_active ||
        !_prepared ||
        bytes == null ||
        type == null ||
        _assetId != null ||
        _checking ||
        _attachAttempted) {
      return;
    }
    final operation = _operation,
        serial = ++_uploadSerial,
        l = L10n.of(context);
    bool current() => _current(operation) && _uploadSerial == serial;
    unawaited(_upload?.cancel());
    setState(() {
      _phase = UploadPhase.requestingTicket;
      _fraction = 0;
      _error = null;
      _finishedUpload = false;
    });
    _upload = _services.media
        .upload(bytes: bytes, contentType: type)
        .listen(
          (progress) {
            if (!current()) return;
            final id = progress.assetId;
            if (id != null && _assetId != null && id != _assetId) {
              setState(() {
                _error = l.editProfilePhotoCheckUnknown;
                _terminalFailure = true;
                _finishedUpload = true;
              });
              unawaited(_upload?.cancel());
              return;
            }
            setState(() {
              _assetId = id ?? _assetId;
              _phase = progress.phase;
              _fraction = progress.fraction;
              _terminalFailure = progress.asset?.hasFailed == true;
              _error = progress.phase == UploadPhase.failed
                  ? l.composerUploadFailed
                  : null;
            });
            if (progress.phase == UploadPhase.ready) {
              if (id == null ||
                  progress.asset?.id != id ||
                  progress.asset?.kind != 'IMAGE' ||
                  progress.asset?.isReady != true) {
                setState(() {
                  _error = l.editProfilePhotoCheckUnknown;
                  _finishedUpload = true;
                });
                return;
              }
              unawaited(_checkAndApply(operation));
            }
          },
          onError: (Object _) {
            if (current()) {
              setState(() {
                _error = l.editProfilePhotoCheckUnknown;
                _finishedUpload = true;
              });
            }
          },
          onDone: () {
            if (current()) setState(() => _finishedUpload = true);
          },
        );
  }

  Future<void> _checkAndApply(int operation) async {
    final id = _assetId, owner = _owner;
    if (id == null ||
        owner == null ||
        !_current(operation) ||
        _checking ||
        _attachAttempted ||
        _terminalFailure) {
      return;
    }
    final l = L10n.of(context);
    setState(() {
      _checking = true;
      _error = null;
    });
    try {
      final asset = await _services.media.readOwnProfileImageExact(id);
      if (!_current(operation)) return;
      if (!asset.isReady) {
        setState(() {
          _checking = false;
          _finishedUpload = true;
          _phase = asset.hasFailed
              ? UploadPhase.failed
              : UploadPhase.processing;
          _terminalFailure = asset.hasFailed;
          _error = asset.hasFailed ? l.composerUploadFailed : null;
        });
        return;
      }
      final fresh = await _services.profiles.ownExact(owner);
      if (!_current(operation)) return;
      if (fresh.avatarMediaId != _previousAssetId) {
        if (_adopt(fresh, operation)) {
          setState(() {
            _profile = fresh;
            _bytes = null;
            _checking = false;
            _reviewOnly = true;
            _error = l.editProfileReviewChanged;
          });
        }
        return;
      }
      _attachAttempted = true;
      widget.onAttempting(true);
      final receipt = await _services.profiles.updateOwnExact(owner, {
        'avatarMediaId': id,
      });
      if (!_current(operation) || !_adopt(receipt, operation)) return;
      setState(() {
        _profile = receipt;
        _previewAsset = asset;
        _applied = true;
        _checking = false;
        _error = null;
      });
      widget.onAttempting(false);
    } catch (_) {
      if (!_current(operation)) return;
      if (_attachAttempted) {
        setState(() {
          _bytes = null;
          _checking = false;
          _reviewOnly = true;
          _error = l.editProfileReviewUnknown;
        });
        widget.onAttempting(false);
      } else {
        setState(() {
          _checking = false;
          _finishedUpload = true;
          _error = l.editProfilePhotoCheckUnknown;
        });
      }
    }
  }

  void _discard() {
    if (!_active || (_attachAttempted && _checking)) return;
    _operation++;
    unawaited(_upload?.cancel());
    _upload = null;
    setState(() {
      _bytes = null;
      _contentType = null;
      _assetId = null;
      _phase = null;
      _fraction = 0;
      _error = null;
      _checking = false;
      _finishedUpload = false;
      _terminalFailure = false;
    });
  }

  void _skip() {
    if (!_active || (_attachAttempted && _checking)) return;
    _reset();
    widget.onSkip();
  }

  @override
  Widget build(BuildContext context) {
    final l = L10n.of(context), colors = context.colors;
    if (!_owns) {
      return EmptyStateView(
        title: l.editProfileScopeUnavailable,
        message: l.editProfileScopeUnavailableBody,
      );
    }
    final bytes = _bytes, phase = _phase;
    final preview = MediaService.profileImageRendition(
      _previewAsset ?? _profile?.avatar,
      targetWidth: 112 * MediaQuery.devicePixelRatioOf(context),
    );
    final fallback = Avatar(
      label: _profile?.title ?? '',
      seed: _profile?.userId,
      size: 112,
    );
    final Widget picture = bytes != null
        ? ClipOval(
            child: Image.memory(
              bytes,
              width: 112,
              height: 112,
              fit: BoxFit.cover,
            ),
          )
        : preview == null
        ? fallback
        : ClipOval(
            child: Image.network(
              preview.url,
              width: 112,
              height: 112,
              fit: BoxFit.cover,
              errorBuilder: (_, _, _) => fallback,
            ),
          );
    final canCheck =
        _finishedUpload &&
        _assetId != null &&
        !_checking &&
        !_terminalFailure &&
        !_attachAttempted &&
        !_reviewOnly;
    return SingleChildScrollView(
      padding: const EdgeInsets.all(Space.x24),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          const SizedBox(height: Space.x16),
          Text(
            l.onboardingPhotoTitle,
            style: Theme.of(context).textTheme.titleLarge,
          ),
          const SizedBox(height: Space.x8),
          Text(
            l.onboardingPhotoBody,
            style: TextStyle(color: colors.textMuted, height: 1.45),
          ),
          const SizedBox(height: Space.x32),
          Center(
            child: Semantics(
              image: true,
              label: bytes != null || _applied
                  ? l.onboardingPhotoChosen
                  : l.onboardingPhotoNone,
              child: picture,
            ),
          ),
          const SizedBox(height: Space.x16),
          if (_preparing)
            const LinearProgressIndicator()
          else if (_reviewOnly || !_prepared) ...[
            if (_error != null)
              Text(_error!, style: TextStyle(color: colors.textMuted)),
            const SizedBox(height: Space.x8),
            OutlinedButton(
              onPressed: _active && !_busy ? _prepare : null,
              child: Text(l.editProfileReviewCurrent),
            ),
          ] else if (phase != null && !_applied) ...[
            UploadProgressRow(
              label: _checking
                  ? l.onboardingPhotoApplying
                  : phase == UploadPhase.processing
                  ? l.editProfilePhotoProcessing
                  : l.composerUploading,
              fraction: _fraction,
              error: _error,
              onRetry: _error != null && _assetId == null && !_attachAttempted
                  ? _start
                  : null,
              onCancel: _attachAttempted ? null : _discard,
            ),
            if (canCheck)
              OutlinedButton(
                key: const Key('onboarding-photo-check'),
                onPressed: _active ? () => _checkAndApply(_operation) : null,
                child: Text(l.editProfilePhotoCheckAction),
              ),
          ] else if (_applied)
            Row(
              mainAxisAlignment: MainAxisAlignment.center,
              children: [
                Icon(
                  Icons.check_circle_outline,
                  color: colors.success,
                  size: 18,
                ),
                const SizedBox(width: Space.x6),
                Text(
                  l.onboardingPhotoSet,
                  style: TextStyle(color: colors.success),
                ),
              ],
            ),
          const SizedBox(height: Space.x24),
          if (_applied)
            FilledButton(
              onPressed: _active && !_busy ? widget.onNext : null,
              child: Text(l.actionNext),
            )
          else
            FilledButton.icon(
              key: const Key('onboarding-photo-choose'),
              onPressed:
                  _active &&
                      _prepared &&
                      !_busy &&
                      !_reviewOnly &&
                      !_attachAttempted
                  ? _choose
                  : null,
              icon: const Icon(Icons.photo_library_outlined),
              label: Text(
                bytes == null
                    ? l.onboardingPhotoChoose
                    : l.onboardingPhotoChooseAnother,
              ),
            ),
          if (!_applied)
            _NotNow(
              onPressed: _active && !(_attachAttempted && _checking)
                  ? _skip
                  : null,
            ),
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

  bool get _ownsScope =>
      !_retired &&
      _owner != null &&
      _owner == _services.session.profileCacheOwner &&
      _session == _services.api.sessionGeneration;

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _owner = _services.session.profileCacheOwner;
    _session = _services.api.sessionGeneration;
    _services.session.addListener(_retireScope);
    _scopeChanges = _services.api.credentialEpochChanges.listen(
      (_) => _retireScope(),
    );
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
      final preferences = await _services.account
          .notificationPreferencesForSettings();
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

  bool get _pushPossible =>
      Environment.pushConfigured && _preferences?.pushAvailable == true;

  Future<void> _turnOn() async {
    if (!_ownsScope || _working) return;
    final l10n = L10n.of(context);
    final choices = Map<String, bool>.of(_choices);
    setState(() => _working = true);
    try {
      if (_preferences != null && choices.isNotEmpty) {
        final fresh = await _services.account
            .notificationPreferencesForSettings();
        if (!mounted || !_ownsScope) return;
        final canPromptPush = Environment.pushConfigured && fresh.pushAvailable;
        final changes = {
          for (final category in fresh.categories)
            if (choices.containsKey(category.category))
              category.category: {
                'inApp': choices[category.category]!,
                'push': canPromptPush
                    ? choices[category.category]!
                    : category.push,
                'email': category.email,
              },
        };
        if (changes.isNotEmpty) {
          final updated = await _services.account.updateNotificationPreferences(
            categories: changes,
          );
          if (!mounted || !_ownsScope) return;
          final actual = {
            for (final category in updated.categories)
              category.category: category,
          };
          for (final entry in changes.entries) {
            final category = actual[entry.key];
            if (category == null ||
                category.inApp != entry.value['inApp'] ||
                category.push != entry.value['push'] ||
                category.email != entry.value['email']) {
              throw const FormatException(
                'Notification preferences unconfirmed.',
              );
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
    final granted = canPrompt
        ? await _services.push.register(prompt: true)
        : false;
    if (!mounted || !_ownsScope) return;
    setState(() => _working = false);
    if (canPrompt) {
      showMessage(
        context,
        granted
            ? l10n.onboardingNotificationsOn
            : l10n.onboardingNotificationsDeclined,
      );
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
          Text(
            l10n.onboardingNotificationsTitle,
            style: Theme.of(context).textTheme.titleLarge,
          ),
          const SizedBox(height: Space.x8),
          Text(
            _pushPossible
                ? l10n.onboardingNotificationsBody
                : l10n.onboardingNotificationsInAppOnly,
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
                          title: Text(
                            notificationCategoryLabel(l10n, entry.key),
                          ),
                          onChanged: !_ownsScope || _working
                              ? null
                              : (value) =>
                                    setState(() => _choices[entry.key] = value),
                        ),
                      if (_pushPossible)
                        Padding(
                          padding: const EdgeInsetsDirectional.only(
                            top: Space.x12,
                          ),
                          child: Row(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Icon(
                                Icons.info_outline,
                                size: 16,
                                color: colors.textSubtle,
                              ),
                              const SizedBox(width: Space.x8),
                              Expanded(
                                child: Text(
                                  l10n.onboardingNotificationsPromptNext(
                                    Brand.name,
                                  ),
                                  style: TextStyle(
                                    color: colors.textSubtle,
                                    fontSize: 12,
                                    height: 1.4,
                                  ),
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
                    child: CircularProgressIndicator(
                      strokeWidth: 2,
                      color: Colors.white,
                    ),
                  )
                : Text(
                    _pushPossible
                        ? l10n.onboardingNotificationsTurnOn
                        : l10n.actionNext,
                  ),
          ),
          _NotNow(onPressed: !_ownsScope || _working ? null : widget.onSkip),
        ],
      ),
    );
  }
}
