import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/config/environment.dart';

void main() {
  test(
    'derived realtime URI preserves IPv6 brackets with or without an explicit port',
    () {
      expect(
        Environment.resolveRealtimeUrl('https://[2001:db8::1]:8443/backend'),
        'wss://[2001:db8::1]:8443/ws',
      );
      expect(
        Environment.resolveRealtimeUrl('https://[2001:db8::1]'),
        'wss://[2001:db8::1]/ws',
      );
    },
  );

  test(
    'derived realtime URI retains existing development ports and root path',
    () {
      expect(
        Environment.resolveRealtimeUrl('http://localhost:8080'),
        'ws://localhost:8081/ws',
      );
      expect(
        Environment.resolveRealtimeUrl('http://[::1]:8080'),
        'ws://[::1]:8081/ws',
      );
      expect(
        Environment.resolveRealtimeUrl(
          'https://api.example.test:8443/backend?ignored=yes#fragment',
        ),
        'wss://api.example.test:8443/ws',
      );
      expect(
        Environment.resolveRealtimeUrl('https://192.0.2.10'),
        'wss://192.0.2.10/ws',
      );
    },
  );

  test('explicit realtime URL is unchanged', () {
    const override = 'wss://[2001:db8::2]:9443/gateway/ws/';
    expect(
      Environment.resolveRealtimeUrl(
        'https://api.example.test',
        override: override,
      ),
      override,
    );
  });
}
