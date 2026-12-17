import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/l10n/generated/app_localizations.dart';
import 'package:nexora_mobile/src/theme/theme.dart';
import 'package:nexora_mobile/src/widgets/paged_list.dart';
import 'package:nexora_mobile/src/widgets/states.dart';

List<String> _rows(String label) => List.generate(24, (i) => '$label-$i');

class _Pages {
  _Pages({this.sameCursor = false, this.failRefresh = false});

  final bool sameCursor;
  final bool failRefresh;
  final key = GlobalKey<PagedListViewState<String>>();
  final controller = ScrollController();
  final oldNext = Completer<PageResult<String>>();
  final freshNext = Completer<PageResult<String>>();
  final requests = <Object?>[];
  final accepted = <(List<String>, bool)>[];
  int _firstCalls = 0;
  int _nextCalls = 0;

  String get freshCursor => sameCursor ? 'old-cursor' : 'fresh-cursor';
  List<String> get items => key.currentState!.items;

  Future<PageResult<String>> load(Object? cursor) async {
    requests.add(cursor);
    if (cursor == null) {
      if (++_firstCalls == 1) return PageResult(_rows('old'), nextCursor: 'old-cursor');
      if (failRefresh) throw StateError('Synthetic refresh failure');
      return PageResult(_rows('fresh'), nextCursor: freshCursor);
    }
    return ++_nextCalls == 1 ? oldNext.future : freshNext.future;
  }

  Future<void> open(WidgetTester tester) async {
    addTearDown(controller.dispose);
    await tester.pumpWidget(
      MaterialApp(
        theme: nexoraLightTheme,
        locale: const Locale('en'),
        localizationsDelegates: const [
          L10n.delegate,
          GlobalMaterialLocalizations.delegate,
          GlobalWidgetsLocalizations.delegate,
          GlobalCupertinoLocalizations.delegate,
        ],
        supportedLocales: L10n.supportedLocales,
        home: Scaffold(
          body: PagedListView<String>(
            key: key,
            controller: controller,
            loader: load,
            itemBuilder: (_, item, index) => SizedBox(height: 80, child: Text(item)),
            emptyTitle: 'Synthetic empty list',
            emptyMessage: 'Synthetic records only',
            onLoaded: (rows, first) => accepted.add((rows, first)),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
  }

  Future<void> scrollToMore(WidgetTester tester) async {
    controller.jumpTo(0);
    controller.jumpTo(controller.position.maxScrollExtent);
    // A deliberately pending next page animates the footer; wait one frame,
    // not for all animations to stop.
    await tester.pump();
  }
}

void main() {
  for (final sameCursor in [false, true]) {
    testWidgets('refreshed list ignores old success even when next cursor is unchanged: $sameCursor', (
      tester,
    ) async {
      final pages = _Pages(sameCursor: sameCursor);
      await pages.open(tester);
      expect(pages.items, _rows('old'));
      await pages.scrollToMore(tester);
      expect(pages.requests, [null, 'old-cursor']);

      await pages.key.currentState!.refresh();
      await tester.pump();
      expect(pages.items, _rows('fresh'));
      await pages.scrollToMore(tester);
      expect(pages.requests, [null, 'old-cursor', null, pages.freshCursor]);

      pages.oldNext.complete(const PageResult(['fresh-0', 'stale'], nextCursor: 'stale-cursor'));
      await tester.pump();
      expect(pages.items, _rows('fresh'));
      expect(pages.accepted.map((p) => p.$2), [true, true]);

      // A late old response must not release the fresh in-flight pagination.
      await pages.scrollToMore(tester);
      expect(pages.requests, [null, 'old-cursor', null, pages.freshCursor]);
      pages.freshNext.complete(const PageResult(['fresh-next']));
      await tester.pumpAndSettle();
      expect(pages.items, [..._rows('fresh'), 'fresh-next']);
      expect(pages.accepted.last.$1, pages.items);
      expect(pages.accepted.map((p) => p.$2), [true, true, false]);
    });
  }

  testWidgets('late old failure cannot put a retry footer on the refreshed list', (tester) async {
    final pages = _Pages();
    await pages.open(tester);
    await pages.scrollToMore(tester);
    await pages.key.currentState!.refresh();
    await tester.pump();

    pages.oldNext.completeError(StateError('Synthetic stale next-page failure'));
    await tester.pump();
    final context = tester.element(find.byType(PagedListView<String>));
    expect(find.text(L10n.of(context).stateLoadMoreFailed), findsNothing);
    expect(pages.items, _rows('fresh'));
    expect(pages.accepted.length, 2);
    await pages.scrollToMore(tester);
    expect(pages.requests, [null, 'old-cursor', null, 'fresh-cursor']);
    expect(
      tester.widgetList<PaginationFooter>(find.byType(PaginationFooter)).any((f) => f.error != null),
      isFalse,
    );
    pages.freshNext.complete(const PageResult(['fresh-next']));
    await tester.pumpAndSettle();
    expect(pages.items.last, 'fresh-next');
  });

  testWidgets('failed refresh preserves the visible rows and current next-page request', (tester) async {
    final pages = _Pages(failRefresh: true);
    await pages.open(tester);
    await pages.scrollToMore(tester);
    await pages.key.currentState!.refresh();
    expect(pages.items, _rows('old'));
    expect(pages.accepted.map((p) => p.$2), [true]);

    pages.oldNext.complete(const PageResult(['old-next']));
    await tester.pumpAndSettle();
    expect(pages.requests, [null, 'old-cursor', null]);
    expect(pages.items, [..._rows('old'), 'old-next']);
    expect(pages.accepted.map((p) => p.$2), [true, false]);
  });
}
