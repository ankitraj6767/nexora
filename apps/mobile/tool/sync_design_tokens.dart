// Copies the generated design tokens into the mobile test fixtures.
//
//   (cd ../../packages/design-tokens && npm run build)   # regenerate dist/nexora_tokens.dart
//   dart run tool/sync_design_tokens.dart                # copy it into test/fixtures
//   dart run tool/sync_design_tokens.dart --check        # exit 1 if the snapshot is stale
//
// Why a snapshot rather than reading dist/ directly: dist/ is a build output and is not committed, so the
// mobile CI job would not have it. The snapshot is committed, and test/design_tokens_test.dart asserts
// that lib/src/theme/tokens.dart matches it value for value — so hand-editing a colour in tokens.dart
// fails CI. When dist/ *is* present (a developer machine, or a CI job that builds the tokens first) the
// same test also asserts the snapshot equals dist/, so a token change upstream cannot be forgotten here.
//
// The generated file is not valid Dart (it declares identifiers like `2xs`), which is why it is kept with
// a `.snapshot` extension and read as text rather than imported.
import 'dart:io';

const source = '../../packages/design-tokens/dist/nexora_tokens.dart';
const target = 'test/fixtures/nexora_tokens.dart.snapshot';

void main(List<String> args) {
  final check = args.contains('--check');
  final generated = File(source);
  if (!generated.existsSync()) {
    stderr.writeln('$source not found. Build it first: (cd ../../packages/design-tokens && npm run build)');
    exitCode = 2;
    return;
  }
  final next = generated.readAsStringSync();
  final snapshot = File(target);
  final current = snapshot.existsSync() ? snapshot.readAsStringSync() : null;
  if (check) {
    if (current != next) {
      stderr.writeln('$target is stale. Run: dart run tool/sync_design_tokens.dart');
      exitCode = 1;
    }
    return;
  }
  snapshot
    ..createSync(recursive: true)
    ..writeAsStringSync(next);
  stdout.writeln(current == next ? 'Snapshot already up to date.' : 'Snapshot updated. Now make tokens.dart match.');
}
