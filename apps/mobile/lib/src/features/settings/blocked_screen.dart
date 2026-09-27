import 'package:flutter/material.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/settings.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../widgets/avatar.dart';
import '../../widgets/states.dart';

/// The block list.
///
/// Unblocking is offered with a stated caveat, because it is the single most misunderstood control in a
/// social product: **unblocking is not undo.** Blocking destroyed the follow edges in both directions and
/// unblocking does not restore them. Somebody expecting their follower back will otherwise conclude the
/// product lost it.
class BlockedScreen extends StatefulWidget {
  const BlockedScreen({super.key});

  @override
  State<BlockedScreen> createState() => _BlockedScreenState();
}

class _BlockedScreenState extends State<BlockedScreen> {
  List<BlockedAccount> _blocked = const [];
  Object? _error;
  bool _loading = true;
  final _busy = <String>{};

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final blocked = await NexoraScope.of(context).social.blocks();
      if (!mounted) return;
      setState(() {
        _blocked = blocked;
        _loading = false;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _error = error;
        _loading = false;
      });
    }
  }

  Future<void> _unblock(BlockedAccount account) async {
    final l10n = L10n.of(context);
    final ok = await confirmDestructive(
      context,
      title: l10n.blockedScreenUnblockTitle(account.title),
      message: l10n.blockedScreenUnblockBody,
      confirmLabel: l10n.actionUnblock,
      cancelLabel: l10n.actionCancel,
    );
    if (!ok || !mounted) return;

    setState(() => _busy.add(account.userId));
    try {
      await NexoraScope.of(context).social.unblock(account.userId);
      if (!mounted) return;
      setState(() => _blocked = _blocked.where((a) => a.userId != account.userId).toList());
      showMessage(context, l10n.blockedScreenUnblocked);
    } catch (error) {
      if (mounted) showMessage(context, describeError(error), isError: true);
    } finally {
      if (mounted) setState(() => _busy.remove(account.userId));
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;

    return Scaffold(
      appBar: AppBar(title: Text(l10n.settingsBlocked)),
      body: _loading
          ? const LoadingState()
          : _error != null
              ? ErrorStateView(error: _error!, onRetry: _load)
              : _blocked.isEmpty
                  ? EmptyStateView(
                      title: l10n.blockedScreenEmptyTitle,
                      message: l10n.blockedScreenEmptyBody,
                      icon: Icons.block,
                    )
                  : RefreshIndicator(
                      onRefresh: _load,
                      child: ListView(
                        children: [
                          Padding(
                            padding: const EdgeInsets.all(Space.x16),
                            child: Text(
                              l10n.blockedScreenExplainer,
                              style: TextStyle(color: colors.textMuted, fontSize: 13, height: 1.45),
                            ),
                          ),
                          for (final account in _blocked)
                            ListTile(
                              // Not tappable through to the profile: a blocked account answers 404 in both
                              // directions, so the row would lead to an error screen.
                              leading: Avatar(label: account.title, seed: account.userId),
                              title: Text(
                                account.title,
                                style: const TextStyle(fontSize: 14, fontWeight: FontWeight.w600),
                              ),
                              subtitle: account.handle == null
                                  ? null
                                  : Text('@${account.handle}',
                                      style: TextStyle(color: colors.textMuted, fontSize: 12)),
                              trailing: _busy.contains(account.userId)
                                  ? const SizedBox(
                                      width: 18,
                                      height: 18,
                                      child: CircularProgressIndicator(strokeWidth: 2))
                                  : OutlinedButton(
                                      onPressed: () => _unblock(account),
                                      style: OutlinedButton.styleFrom(
                                        minimumSize: const Size(0, 34),
                                        padding: const EdgeInsets.symmetric(horizontal: Space.x12),
                                        textStyle: const TextStyle(fontSize: 13),
                                      ),
                                      child: Text(l10n.actionUnblock),
                                    ),
                            ),
                          const SizedBox(height: Space.x24),
                        ],
                      ),
                    ),
    );
  }
}
