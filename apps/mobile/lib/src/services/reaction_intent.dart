import '../models/comment.dart';
import 'outbox.dart';
import 'services.dart';

enum ReactionIntentKind { confirmed, queued, review, refused, retired }

class ReactionIntentResult {
  const ReactionIntentResult(this.kind, {this.summary, this.error});
  final ReactionIntentKind kind;
  final ReactionSummary? summary;
  final Object? error;
}

/// The caller captures its own immutable target/owner/credential scope before
/// invoking. Physically offline intent can queue; the initial online request is
/// persisted as review-only before dispatch. No ambiguous result is replayed.
Future<ReactionIntentResult> changeReactionIntent({
  required Services services,
  required String targetType,
  required String targetId,
  required String owner,
  required String? desired,
  required bool Function() current,
}) async {
  if (!current()) return const ReactionIntentResult(ReactionIntentKind.retired);
  final queue = services.outbox;
  if (queue.reviewedReactionFor(targetType, targetId) != null) {
    return const ReactionIntentResult(ReactionIntentKind.review);
  }
  final offlineBeforeDispatch =
      services.network.deviceOffline || !services.session.isValidated;
  OutboxEntry? review;
  try {
    if (offlineBeforeDispatch) {
      await queue.enqueueReaction(
        targetType: targetType,
        targetId: targetId,
        reactionType: desired,
        expectedOwner: owner,
      );
      return ReactionIntentResult(
        current() ? ReactionIntentKind.queued : ReactionIntentKind.retired,
      );
    }
    review = await queue.rememberReactionForReview(
      targetType: targetType,
      targetId: targetId,
      reactionType: desired,
      expectedOwner: owner,
    );
    if (!current() || !queue.mayDispatchReaction(review)) {
      return const ReactionIntentResult(ReactionIntentKind.retired);
    }
    final summary = await services.reactions.setReactionExact(
      targetType: targetType,
      targetId: targetId,
      reactionType: desired,
    );
    if (!current()) {
      return const ReactionIntentResult(ReactionIntentKind.retired);
    }
    if (!await queue.completeReaction(review, summary)) {
      return ReactionIntentResult(
        current() ? ReactionIntentKind.review : ReactionIntentKind.retired,
      );
    }
    return current()
        ? ReactionIntentResult(ReactionIntentKind.confirmed, summary: summary)
        : const ReactionIntentResult(ReactionIntentKind.retired);
  } catch (error) {
    if (!current()) {
      return const ReactionIntentResult(ReactionIntentKind.retired);
    }
    final refused = reactionDefiniteRefusal(error);
    if (review != null && refused) {
      try {
        await queue.refuseReaction(review);
      } catch (_) {}
    }
    return current()
        ? ReactionIntentResult(
            refused ? ReactionIntentKind.refused : ReactionIntentKind.review,
            error: error,
          )
        : const ReactionIntentResult(ReactionIntentKind.retired);
  } finally {
    if (review != null) queue.finishReactionAttempt(review);
  }
}
