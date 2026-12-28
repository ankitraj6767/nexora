/// The onboarding steps, in order, and the bookkeeping of moving through them.
///
/// Kept apart from the widgets so the rules — which steps may be skipped, what "done" means, what each
/// transition reports — are plain Dart a unit test can drive without pumping a screen.
///
/// The order follows `docs/product/USER_FLOWS.md` §2 as far as this client has the steps, and the web's
/// `/onboarding/*` for the ones it adds (a separate communities step, a closing "done" step). Signup,
/// verification and contact discovery happen elsewhere or not at all on mobile.
enum OnboardingStep {
  welcome('welcome'),
  displayName('display_name'),
  photo('avatar'),
  handle('handle'),
  profile('bio'),
  interests('interests'),
  languages('languages'),
  people('people'),
  communities('communities'),
  notifications('notifications'),
  privacy('privacy'),
  done('done', skippable: false);

  const OnboardingStep(this.key, {this.skippable = true});

  /// The `stepKey` analytics property (`EVENT_SCHEMA.md`: `onboarding_step_*`).
  final String key;

  /// Canonical backend step numbers are independent of this UI's order.
  int? get canonicalNumber => switch (this) {
    welcome => 1,
    handle => 4,
    displayName => 5,
    photo => 6,
    profile => 7,
    interests => 8,
    languages => 9,
    people => 12,
    communities => 13,
    privacy => 14,
    notifications => 15,
    done => null,
  };

  /// The combined profile screen reviews both bio and location, exactly as
  /// the web guide does. They remain separate persistent server decisions.
  List<int> get canonicalNumbers =>
      this == profile ? const [7, 10] : [?canonicalNumber];

  /// Every step but the last may be left without doing it: onboarding is never a prerequisite for reading,
  /// and the account already has a handle and a name from registration.
  final bool skippable;
}

/// Where the person is, and what they did at each step.
class OnboardingProgress {
  OnboardingProgress({
    this.steps = OnboardingStep.values,
    DateTime Function()? clock,
  }) : _clock = clock ?? DateTime.now {
    _startedAt = _clock();
    _stepStartedAt = _startedAt;
  }

  final List<OnboardingStep> steps;
  final DateTime Function() _clock;
  late final DateTime _startedAt;
  late DateTime _stepStartedAt;

  int _index = 0;
  final List<OnboardingStep> completed = [];
  final List<OnboardingStep> skipped = [];

  /// Follows made and communities joined along the way, for `onboarding_completed`.
  int connectionsMade = 0;
  int communitiesJoined = 0;

  /// Resume the first undecided native step, not the backend's numeric
  /// position: device-specific flows need not use the same step ordering.
  void restore(Set<int> completedNumbers, Set<int> skippedNumbers) {
    completed
      ..clear()
      ..addAll(
        steps.where((step) {
          final numbers = step.canonicalNumbers;
          return numbers.isNotEmpty &&
              numbers.every(
                (n) =>
                    completedNumbers.contains(n) || skippedNumbers.contains(n),
              ) &&
              numbers.any(completedNumbers.contains);
        }),
      );
    skipped
      ..clear()
      ..addAll(
        steps.where((step) {
          final numbers = step.canonicalNumbers;
          return numbers.isNotEmpty && numbers.every(skippedNumbers.contains);
        }),
      );
    final undecided = steps.indexWhere(
      (step) => !completed.contains(step) && !skipped.contains(step),
    );
    _index = undecided < 0 ? steps.length - 1 : undecided;
    _stepStartedAt = _clock();
  }

  int get index => _index;
  OnboardingStep get current => steps[_index];
  bool get isLast => _index == steps.length - 1;

  /// The current step was done. Returns the next step, or null when that was the last.
  OnboardingStep? complete() => _advance(skippedIt: false);

  /// The current step was left without doing it. A step that cannot be skipped stays where it is, and the
  /// same step is returned.
  OnboardingStep? skip() {
    if (!current.skippable) return current;
    return _advance(skippedIt: true);
  }

  OnboardingStep? _advance({required bool skippedIt}) {
    final step = current;
    (skippedIt ? skipped : completed)
      ..remove(step)
      ..add(step);
    if (isLast) return null;
    _index += 1;
    _stepStartedAt = _clock();
    return current;
  }

  /// `onboarding_step_viewed` / `_completed` / `_skipped` properties for the current step: `step` is
  /// 1-based, `elapsedMs` is the time spent on it so far.
  Map<String, Object?> stepProperties() => {
    'step': _index + 1,
    'stepKey': current.key,
    'elapsedMs': _clock().difference(_stepStartedAt).inMilliseconds,
  };

  /// `onboarding_completed` properties.
  Map<String, Object?> completedProperties() => {
    'stepsCompleted': completed.length,
    'stepsSkipped': [for (final step in skipped) step.key],
    'totalElapsedMs': _clock().difference(_startedAt).inMilliseconds,
    'connectionsMade': connectionsMade,
    'communitiesJoined': communitiesJoined,
  };
}
