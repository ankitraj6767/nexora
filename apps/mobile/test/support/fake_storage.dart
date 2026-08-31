import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:mocktail/mocktail.dart';

/// An in-memory stand-in for the platform secure store.
///
/// Built on `mocktail` rather than by implementing [FlutterSecureStorage] directly, because that class
/// carries seven optional platform-options parameters per method — an explicit implementation would break
/// on any upstream signature change, whereas `noSuchMethod` dispatch does not care.
class FakeSecureStorage extends Mock implements FlutterSecureStorage {}

/// Wires a [FakeSecureStorage] to a map and returns it.
///
/// The map is handed back so a test can assert on what was persisted — which for the token store is the
/// whole point: "the tokens were *not* cleared" is the assertion that pins the offline-launch fix.
FakeSecureStorage inMemorySecureStorage(Map<String, String> data) {
  final storage = FakeSecureStorage();

  when(() => storage.read(key: any(named: 'key'))).thenAnswer((invocation) async {
    final key = invocation.namedArguments[const Symbol('key')] as String;
    return data[key];
  });

  when(() => storage.write(key: any(named: 'key'), value: any(named: 'value')))
      .thenAnswer((invocation) async {
    final key = invocation.namedArguments[const Symbol('key')] as String;
    final value = invocation.namedArguments[const Symbol('value')] as String?;
    if (value == null) {
      data.remove(key);
    } else {
      data[key] = value;
    }
  });

  when(() => storage.delete(key: any(named: 'key'))).thenAnswer((invocation) async {
    final key = invocation.namedArguments[const Symbol('key')] as String;
    data.remove(key);
  });

  return storage;
}
