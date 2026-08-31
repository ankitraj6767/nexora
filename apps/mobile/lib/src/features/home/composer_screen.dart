import 'package:flutter/material.dart';

import '../../core/api_exception.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/format.dart';

/// Compose a post. Text and an audience; the server extracts entities from the body itself, so no
/// markup is sent. Returns the created post's id via `Navigator.pop` so the caller can react.
class ComposerScreen extends StatefulWidget {
  const ComposerScreen({super.key});

  @override
  State<ComposerScreen> createState() => _ComposerScreenState();
}

class _ComposerScreenState extends State<ComposerScreen> {
  final _body = TextEditingController();
  String _audience = 'PUBLIC';
  bool _busy = false;
  String? _error;

  static const _maxChars = 5000;
  static const _audiences = ['PUBLIC', 'FOLLOWERS', 'FRIENDS', 'CLOSE_FRIENDS', 'PRIVATE'];

  @override
  void initState() {
    super.initState();
    _body.addListener(() => setState(() {}));
  }

  @override
  void dispose() {
    _body.dispose();
    super.dispose();
  }

  Future<void> _post() async {
    final body = _body.text.trim();
    if (body.isEmpty) {
      setState(() => _error = 'Write something to post.');
      return;
    }
    final services = NexoraScope.of(context);
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final created = await services.posts.create(body: body, audience: _audience);
      if (!mounted) return;
      Navigator.of(context).pop(created.id);
    } on ApiException catch (e) {
      setState(() => _error = e.message);
    } catch (_) {
      setState(() => _error = 'Something went wrong. Please try again.');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    final remaining = _maxChars - _body.text.characters.length;
    final canPost = _body.text.trim().isNotEmpty && remaining >= 0 && !_busy;

    return Scaffold(
      appBar: AppBar(
        title: const Text('New post'),
        actions: [
          Padding(
            padding: const EdgeInsets.only(right: Space.x8),
            child: FilledButton(
              onPressed: canPost ? _post : null,
              child: _busy
                  ? const SizedBox(
                      height: 16,
                      width: 16,
                      child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white),
                    )
                  : const Text('Post'),
            ),
          ),
        ],
      ),
      body: SafeArea(
        child: Padding(
          padding: const EdgeInsets.all(Space.x16),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              if (_error != null)
                Container(
                  margin: const EdgeInsets.only(bottom: Space.x12),
                  padding: const EdgeInsets.symmetric(horizontal: Space.x12, vertical: Space.x8),
                  decoration: BoxDecoration(
                    color: colors.dangerSubtle,
                    borderRadius: BorderRadius.circular(Radii.md),
                  ),
                  child: Text(_error!, style: TextStyle(color: colors.danger)),
                ),
              Row(
                children: [
                  Icon(Icons.visibility_outlined, size: 18, color: colors.textMuted),
                  const SizedBox(width: Space.x8),
                  DropdownButton<String>(
                    value: _audience,
                    underline: const SizedBox.shrink(),
                    onChanged: _busy
                        ? null
                        : (value) => setState(() => _audience = value ?? 'PUBLIC'),
                    items: [
                      for (final a in _audiences)
                        DropdownMenuItem(value: a, child: Text(audienceLabel(a))),
                    ],
                  ),
                ],
              ),
              const SizedBox(height: Space.x8),
              Expanded(
                child: TextField(
                  controller: _body,
                  autofocus: true,
                  maxLines: null,
                  expands: true,
                  textAlignVertical: TextAlignVertical.top,
                  decoration: const InputDecoration(
                    hintText: 'Share an update\u2026',
                    border: InputBorder.none,
                    enabledBorder: InputBorder.none,
                    focusedBorder: InputBorder.none,
                    filled: false,
                  ),
                  style: const TextStyle(fontSize: 16, height: 1.4),
                ),
              ),
              Align(
                alignment: Alignment.centerRight,
                child: Text(
                  '$remaining',
                  style: TextStyle(
                    color: remaining < 0 ? colors.danger : colors.textSubtle,
                    fontSize: 12,
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
