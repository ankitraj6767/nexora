import '../core/api_client.dart';
import '../models/conversation.dart';

/// The messaging inbox. `GET /conversations` returns a bare array; the conversation view and history
/// live behind their own endpoints, which the thread screen consumes.
class ConversationService {
  ConversationService(this._api);

  final NexoraApiClient _api;

  Future<List<Conversation>> inbox({int limit = 30}) async {
    final json = await _api.get('/api/v1/conversations?limit=$limit');
    return (json as List<dynamic>)
        .whereType<Map<String, dynamic>>()
        .map(Conversation.fromJson)
        .toList(growable: false);
  }

  /// Conversations, not messages. Returns 0 on failure — a badge should not fail a screen.
  Future<int> unreadCount() async {
    try {
      final json = await _api.get('/api/v1/conversations/unread-count');
      if (json is Map<String, dynamic>) {
        return (json['conversations'] as num?)?.toInt() ?? 0;
      }
    } catch (_) {
      // Non-fatal.
    }
    return 0;
  }
}
