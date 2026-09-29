import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter/semantics.dart';
import 'package:flutter/services.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/story_sticker_layout.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';

/// One sticker on the create screen's preview.
@immutable
class PlacedStorySticker {
  const PlacedStorySticker({
    required this.key,
    required this.kind,
    required this.label,
    required this.spokenName,
    required this.position,
  });

  /// [StickerLayout.mentionKey] or [StickerLayout.pollKey].
  final String key;

  /// `MENTION` | `POLL`.
  final String kind;

  /// What the chip shows.
  final String label;

  /// What a screen reader calls it: the handle, or the poll with its question.
  final String spokenName;
  final StickerPoint position;
}

/// The stickers laid over the preview frame, each draggable into place.
///
/// Laid out exactly as the viewer lays them out (`StoryStickerLayer`: `Align` at `x * 2 - 1`, `y * 2 - 1`), so
/// the preview is where the sticker lands. Every move goes through [StickerLayout], which clamps it to the kind's
/// safe area. Besides dragging, each sticker is focusable and moves with a hardware keyboard's arrow keys (Shift
/// for larger steps), and offers "move left/right/up/down" as screen-reader custom actions; its label says where
/// it is, and each finished move is announced. Empty space passes touches through to the frame beneath, so the
/// text field of a text story stays usable.
class StickerPositionLayer extends StatelessWidget {
  const StickerPositionLayer({
    super.key,
    required this.stickers,
    required this.onMoved,
    this.enabled = true,
  });

  final List<PlacedStorySticker> stickers;
  final void Function(String key, StickerPoint position) onMoved;
  final bool enabled;

  @override
  Widget build(BuildContext context) {
    return LayoutBuilder(
      builder: (context, constraints) => Stack(
        fit: StackFit.expand,
        children: [
          for (final sticker in stickers)
            _StickerHandle(
              key: ValueKey('story-sticker-handle-${sticker.key}'),
              sticker: sticker,
              frame: constraints.biggest,
              enabled: enabled,
              onMoved: (position) => onMoved(sticker.key, position),
            ),
        ],
      ),
    );
  }
}

class _StickerHandle extends StatefulWidget {
  const _StickerHandle({
    super.key,
    required this.sticker,
    required this.frame,
    required this.enabled,
    required this.onMoved,
  });

  final PlacedStorySticker sticker;
  final Size frame;
  final bool enabled;
  final ValueChanged<StickerPoint> onMoved;

  @override
  State<_StickerHandle> createState() => _StickerHandleState();
}

class _StickerHandleState extends State<_StickerHandle> {
  final _focus = FocusNode(debugLabel: 'story-sticker');
  bool _focused = false;

  /// The position during a drag, so consecutive updates compound before the parent has rebuilt.
  StickerPoint? _dragging;

  PlacedStorySticker get _sticker => widget.sticker;

  @override
  void dispose() {
    _focus.dispose();
    super.dispose();
  }

  void _announce(StickerPoint position) {
    final l10n = L10n.of(context);
    final percent = StickerLayout.percent(position);
    SemanticsService.sendAnnouncement(
      View.of(context),
      l10n.storyStickerMoved(_sticker.spokenName, percent.x, percent.y),
      Directionality.of(context),
    );
  }

  void _nudge({int dx = 0, int dy = 0, bool large = false}) {
    if (!widget.enabled) return;
    final next = StickerLayout.nudge(_sticker.kind, _sticker.position, dx: dx, dy: dy, large: large);
    widget.onMoved(next);
    _announce(next);
  }

  KeyEventResult _onKey(FocusNode node, KeyEvent event) {
    if (event is! KeyDownEvent && event is! KeyRepeatEvent) return KeyEventResult.ignored;
    final large = HardwareKeyboard.instance.isShiftPressed;
    final key = event.logicalKey;
    if (key == LogicalKeyboardKey.arrowLeft) {
      _nudge(dx: -1, large: large);
    } else if (key == LogicalKeyboardKey.arrowRight) {
      _nudge(dx: 1, large: large);
    } else if (key == LogicalKeyboardKey.arrowUp) {
      _nudge(dy: -1, large: large);
    } else if (key == LogicalKeyboardKey.arrowDown) {
      _nudge(dy: 1, large: large);
    } else {
      return KeyEventResult.ignored;
    }
    return KeyEventResult.handled;
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final position = _dragging ?? _sticker.position;
    final percent = StickerLayout.percent(position);
    return Align(
      alignment: Alignment(position.x * 2 - 1, position.y * 2 - 1),
      child: Semantics(
        button: true,
        label: l10n.storyStickerMoveLabel(_sticker.spokenName, percent.x, percent.y),
        hint: l10n.storyStickerPositionHint,
        customSemanticsActions: widget.enabled
            ? {
                CustomSemanticsAction(label: l10n.storyStickerMoveLeft): () => _nudge(dx: -1),
                CustomSemanticsAction(label: l10n.storyStickerMoveRight): () => _nudge(dx: 1),
                CustomSemanticsAction(label: l10n.storyStickerMoveUp): () => _nudge(dy: -1),
                CustomSemanticsAction(label: l10n.storyStickerMoveDown): () => _nudge(dy: 1),
              }
            : null,
        excludeSemantics: true,
        child: Focus(
          focusNode: _focus,
          canRequestFocus: widget.enabled,
          onKeyEvent: _onKey,
          onFocusChange: (focused) => setState(() => _focused = focused),
          child: RawGestureDetector(
            gestures: {
              _EagerPanGestureRecognizer: GestureRecognizerFactoryWithHandlers<_EagerPanGestureRecognizer>(
                _EagerPanGestureRecognizer.new,
                (recognizer) => recognizer
                  ..onStart = widget.enabled
                      ? (_) {
                          _focus.requestFocus();
                          setState(() => _dragging = _sticker.position);
                        }
                      : null
                  ..onUpdate = widget.enabled
                      ? (details) {
                          final from = _dragging ?? _sticker.position;
                          final next = StickerLayout.dragged(_sticker.kind, from, details.delta.dx,
                              details.delta.dy, widget.frame.width, widget.frame.height);
                          setState(() => _dragging = next);
                          widget.onMoved(next);
                        }
                      : null
                  ..onEnd = widget.enabled
                      ? (_) {
                          final settled = _dragging ?? _sticker.position;
                          setState(() => _dragging = null);
                          _announce(settled);
                        }
                      : null
                  ..onCancel = () => setState(() => _dragging = null),
              ),
            },
            child: ConstrainedBox(
              constraints: const BoxConstraints(minWidth: 48, minHeight: 48),
              child: Center(
                widthFactor: 1,
                heightFactor: 1,
                child: DecoratedBox(
                  decoration: BoxDecoration(
                    color: colors.surface.withValues(alpha: 0.95),
                    borderRadius: BorderRadius.circular(Radii.md),
                    border: Border.all(
                      color: _focused || _dragging != null ? colors.accent : colors.border,
                      width: _focused || _dragging != null ? 2 : 1,
                    ),
                  ),
                  child: Padding(
                    padding: const EdgeInsets.symmetric(horizontal: Space.x8, vertical: Space.x4),
                    child: ConstrainedBox(
                      constraints: const BoxConstraints(maxWidth: 160),
                      child: Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Icon(Icons.open_with, size: 14, color: colors.textMuted),
                          const SizedBox(width: Space.x4),
                          Flexible(
                            child: Text(
                              _sticker.label,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: TextStyle(color: colors.text, fontSize: 13, fontWeight: FontWeight.w600),
                            ),
                          ),
                        ],
                      ),
                    ),
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// A pan that claims the pointer as soon as it lands on a sticker.
///
/// The preview sits in a scrolling list, and a vertical drag recogniser wins the gesture arena after a smaller
/// slop than a pan does — so without this, dragging a sticker up or down would scroll the page instead.
class _EagerPanGestureRecognizer extends PanGestureRecognizer {
  _EagerPanGestureRecognizer();

  @override
  void addAllowedPointer(PointerDownEvent event) {
    super.addAllowedPointer(event);
    resolve(GestureDisposition.accepted);
  }
}
