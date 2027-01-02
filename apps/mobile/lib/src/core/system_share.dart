import 'dart:typed_data';

import 'package:flutter/widgets.dart';
import 'package:share_plus/share_plus.dart';

import '../config/environment.dart';

enum SystemShareOutcome { shared, dismissed, unavailable }

/// The platform share sheet, behind a seam.
///
/// A plain function slot rather than a service, because the only thing a test needs is to see *what* was
/// shared without a platform channel answering — and the only thing production needs is share_plus.
class SystemShare {
  const SystemShare._();

  /// Replaced in tests. A shown sheet alone is not a confirmed share.
  static Future<SystemShareOutcome> Function(
    Uri uri, {
    String? subject,
    Rect? origin,
  })
  shareUri = _platform;

  static Future<SystemShareOutcome> _platform(
    Uri uri, {
    String? subject,
    Rect? origin,
  }) async {
    final result = await SharePlus.instance.share(
      ShareParams(uri: uri, subject: subject, sharePositionOrigin: origin),
    );
    return switch (result.status) {
      ShareResultStatus.success => SystemShareOutcome.shared,
      ShareResultStatus.dismissed => SystemShareOutcome.dismissed,
      ShareResultStatus.unavailable => SystemShareOutcome.unavailable,
    };
  }

  /// Public event calendar bytes, behind the same explicit platform seam.
  /// No app-managed path or persistent file is retained by this client.
  static Future<SystemShareOutcome> Function(Uint8List bytes, {Rect? origin})
  shareCalendarFile = _platformCalendar;

  static Future<SystemShareOutcome> _platformCalendar(
    Uint8List bytes, {
    Rect? origin,
  }) async {
    final result = await SharePlus.instance.share(
      ShareParams(
        files: [XFile.fromData(bytes, mimeType: 'text/calendar')],
        fileNameOverrides: const ['event.ics'],
        sharePositionOrigin: origin,
      ),
    );
    return switch (result.status) {
      ShareResultStatus.success => SystemShareOutcome.shared,
      ShareResultStatus.dismissed => SystemShareOutcome.dismissed,
      ShareResultStatus.unavailable => SystemShareOutcome.unavailable,
    };
  }

  /// Where the sheet should anchor on an iPad: the widget that opened it. iPadOS throws without one.
  static Rect? originOf(BuildContext context) {
    final box = context.findRenderObject();
    if (box is! RenderBox || !box.hasSize) return null;
    return box.localToGlobal(Offset.zero) & box.size;
  }
}

/// The canonical web URL for a post. A web URL rather than a deep link, because it is pasted into other
/// apps, and a custom scheme would be dead everywhere but this phone. The web client serves /p/{id}.
Uri postWebUri(String postId) =>
    Uri.parse('${Environment.webBaseUrl}/p/${Uri.encodeComponent(postId)}');
