import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/services/push_service.dart';

/// An `EVENT_DISCUSSION` push carries `/e/{id}?focus=discussion#discussion-heading` (NotificationCopy.path), and a tap
/// must land on the event's discussion, the way the in-app row already does.
void main() {
  test('an EVENT_DISCUSSION push opens the event focused on its discussion', () {
    expect(pushTargetRoute('/e/ev-1?focus=discussion#discussion-heading'), '/e/ev-1?focus=discussion');
    expect(pushTargetRoute('/e/ev-1?focus=discussion'), '/e/ev-1?focus=discussion');
    // The web anchor alone is understood too, so a server that only sends the fragment still lands right.
    expect(pushTargetRoute('/e/ev-1#discussion-heading'), '/e/ev-1?focus=discussion');
  });

  test('other event pushes open the event unfocused, and no other query survives', () {
    expect(pushTargetRoute('/e/ev-1'), '/e/ev-1');
    expect(pushTargetRoute('/e/ev-1?focus=tickets'), '/e/ev-1');
    expect(pushTargetRoute('/e/ev-1?utm=x&focus=discussion'), '/e/ev-1?focus=discussion');
    expect(pushTargetRoute('/e/ev-1?next=https://evil.example'), '/e/ev-1');
  });

  test('the other paths are unchanged', () {
    expect(pushTargetRoute('/p/abc?focus=discussion'), '/p/abc');
    expect(pushTargetRoute('/e/'), '/activity');
    expect(pushTargetRoute('/events'), '/events');
  });
}
