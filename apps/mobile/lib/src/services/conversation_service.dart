import '../core/api_client.dart';
import '../models/conversation.dart';
import 'message_service.dart';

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

  /// Conversations, not messages. Unknown never means zero.
  Future<int?> unreadCount() => MessageService(_api).unreadCount();
}
