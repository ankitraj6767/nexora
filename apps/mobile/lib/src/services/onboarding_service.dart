import '../core/api_client.dart';
import '../core/api_exception.dart';

/// The server's actual per-viewer onboarding progress receipt.
class OnboardingReceipt {
  const OnboardingReceipt({
    required this.state,
    required this.completed,
    required this.skipped,
    required this.newlyCompleted,
  });
  final String state;
  final Set<int> completed;
  final Set<int> skipped;
  final bool newlyCompleted;

  factory OnboardingReceipt.fromJson(Object? raw) {
    if (raw is! Map<String, dynamic>) throw const FormatException('Invalid onboarding receipt.');
    final state = raw['state'];
    final current = raw['currentStep'];
    final newlyCompleted = raw['newlyCompleted'];
    if (state is! String || !['NOT_STARTED', 'IN_PROGRESS', 'COMPLETED'].contains(state) ||
        current is! int || current < 1 || current > 15 || newlyCompleted is! bool ||
        (newlyCompleted && state != 'COMPLETED')) {
      throw const FormatException('Invalid onboarding state.');
    }
    final startedAt = raw['startedAt'];
    final completedAt = raw['completedAt'];
    bool timestamp(Object? value) => value is String && DateTime.tryParse(value) != null;
    if (!raw.containsKey('startedAt') || !raw.containsKey('completedAt') ||
        (state == 'NOT_STARTED' ? startedAt != null : !timestamp(startedAt)) ||
        (state == 'COMPLETED' ? !timestamp(completedAt) : completedAt != null)) {
      throw const FormatException('Invalid onboarding timestamps.');
    }
    Set<int> steps(Object? values) {
      if (values is! List || values.any((value) => value is! int || value < 1 || value > 15)) {
        throw const FormatException('Invalid onboarding steps.');
      }
      final result = values.cast<int>().toSet();
      if (result.length != values.length) throw const FormatException('Duplicate onboarding steps.');
      return result;
    }
    final completed = steps(raw['completedSteps']);
    final skipped = steps(raw['skippedSteps']);
    if (completed.intersection(skipped).isNotEmpty) throw const FormatException('Conflicting onboarding states.');
    return OnboardingReceipt(state: state, completed: completed, skipped: skipped, newlyCompleted: newlyCompleted);
  }
}

class OnboardingService {
  const OnboardingService(this._api);
  final NexoraApiClient _api;

  Future<OnboardingReceipt> start() => _action('/api/v1/users/me/onboarding/start');
  Future<OnboardingReceipt> complete() => _action('/api/v1/users/me/onboarding/complete');
  Future<OnboardingReceipt> step(int number, {required bool skipped}) =>
      _action('/api/v1/users/me/onboarding/steps/$number', body: {'skipped': skipped});

  Future<OnboardingReceipt> _action(String path, {Object? body}) async {
    final generation = _api.sessionGeneration;
    final raw = await _api.postExactSession(path, body: body, expectedStatus: 200);
    if (generation != _api.sessionGeneration || raw == null) {
      throw ApiException(status: 409, code: 'ONBOARDING_UNCONFIRMED', message: 'Onboarding progress could not be confirmed.');
    }
    return OnboardingReceipt.fromJson(raw);
  }
}
