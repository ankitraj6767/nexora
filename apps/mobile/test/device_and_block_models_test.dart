import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/models/auth.dart';
import 'package:nexora_mobile/src/models/conversation.dart';
import 'package:nexora_mobile/src/models/cursor_page.dart';
import 'package:nexora_mobile/src/models/message.dart';

void main() {
  group('LoginResult: new-device verification', () {
    test('DEVICE_VERIFICATION_REQUIRED carries the ticket, channel and masked destination', () {
      final result = LoginResult.fromJson({
        'status': 'DEVICE_VERIFICATION_REQUIRED',
        'newDevice': true,
        'reactivated': false,
        'deviceVerification': {
          'deviceTicket': 'ticket-123',
          'channel': 'EMAIL',
          'destinationHint': 'a•••@example.com',
          'expiresAt': '2026-09-29T10:00:00Z',
        },
      });
      expect(result.needsDeviceVerification, isTrue);
      expect(result.needsMfa, isFalse);
      expect(result.tokens, isNull);
      expect(result.deviceTicket, 'ticket-123');
      expect(result.deviceChannel, 'EMAIL');
      expect(result.deviceDestinationHint, 'a•••@example.com');
    });

    test('the status without a ticket is not treated as a device step', () {
      final result = LoginResult.fromJson({'status': 'DEVICE_VERIFICATION_REQUIRED'});
      expect(result.needsDeviceVerification, isFalse);
    });

    test('an ordinary MFA response is unaffected', () {
      final result = LoginResult.fromJson({
        'status': 'MFA_REQUIRED',
        'mfa': {'mfaTicket': 'm', 'methods': ['totp']},
      });
      expect(result.needsMfa, isTrue);
      expect(result.needsDeviceVerification, isFalse);
    });
  });

  group('Conversation.readOnly', () {
    Map<String, dynamic> base() => {
          'id': 'c1',
          'type': 'DIRECT',
          'participants': const [],
          'unreadCount': 0,
          'unreadCapped': false,
          'muted': false,
        };

    test('parses the flag', () {
      expect(Conversation.fromJson({...base(), 'readOnly': true}).readOnly, isTrue);
    });

    test('defaults to false for servers that predate it', () {
      expect(Conversation.fromJson(base()).readOnly, isFalse);
    });
  });

  test('message search pages parse through CursorPage', () {
    final page = CursorPage.fromJson({
      'items': [
        {
          'id': 'm1',
          'conversationId': 'c1',
          'senderId': 'u1',
          'senderHandle': 'priya',
          'senderDisplayName': 'Priya',
          'kind': 'TEXT',
          'body': 'kiwifruit',
          'media': const [],
          'reactionCount': 0,
          'readBy': const [],
          'editedFlag': false,
          'deletedForEveryone': false,
          'pendingReview': false,
          'sentAt': '2026-09-28T10:00:00Z',
        },
      ],
      'nextCursor': 'abc',
    }, Message.fromJson);
    expect(page.items.single.body, 'kiwifruit');
    expect(page.items.single.conversationId, 'c1');
    expect(page.hasMore, isTrue);
  });
}
