import 'package:flutter/material.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/page_profile.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../widgets/avatar.dart';
import '../../widgets/states.dart';
import '../../widgets/user_picker.dart';

/// Page roles: who can administer, edit or read insights for a page.
///
/// `GET/POST /pages/{id}/roles` and `DELETE /pages/{id}/roles/{userId}`. Admin only, which the server
/// enforces; the screen is only linked for [PageProfile.isAdmin], and a non-admin who deep-links here sees
/// the server's refusal rather than a list they cannot change.
///
/// The server refuses three changes — demoting the last admin, changing your own role, and an admin
/// changing the owner's — and this screen does not second-guess two of them: it has no owner flag or admin
/// count it could trust, so the server's message is shown as-is. The one it *can* know is "this is you",
/// and that row's controls are disabled with the reason stated rather than offered and refused.
class PageRolesScreen extends StatefulWidget {
  const PageRolesScreen({super.key, required this.pageId});

  final String pageId;

  @override
  State<PageRolesScreen> createState() => _PageRolesScreenState();
}

/// The roles a page member can hold, strongest first — the API's `PageRole`.
const pageRoles = ['ADMIN', 'EDITOR', 'ANALYST'];

class _PageRolesScreenState extends State<PageRolesScreen> {
  PageProfile? _page;
  List<PageMember> _members = const [];
  Object? _error;
  bool _loading = true;
  bool _busy = false;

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
    final pages = NexoraScope.of(context).pages;
    try {
      final results = await Future.wait<Object>([pages.byId(widget.pageId), pages.members(widget.pageId)]);
      if (!mounted) return;
      setState(() {
        _page = results[0] as PageProfile;
        _members = results[1] as List<PageMember>;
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

  Future<void> _run(Future<List<PageMember>?> Function() action, String success) async {
    setState(() => _busy = true);
    try {
      final roster = await action();
      if (!mounted) return;
      if (roster != null) {
        setState(() => _members = roster);
      } else {
        await _load();
      }
      if (mounted) showMessage(context, success);
    } catch (error) {
      if (mounted) showMessage(context, describeError(error), isError: true);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _add() async {
    final l10n = L10n.of(context);
    final pages = NexoraScope.of(context).pages;
    final person = await showUserPicker(context, title: l10n.pageRolesAddTitle);
    if (person == null || !mounted) return;
    final role = await _chooseRole(current: null, name: person.title);
    if (role == null || !mounted) return;
    await _run(
      () => pages.assignRole(widget.pageId, userId: person.id, role: role),
      l10n.pageRolesGranted(person.title, pageRoleLabel(l10n, role)),
    );
  }

  Future<String?> _chooseRole({required String? current, required String name}) {
    final l10n = L10n.of(context);
    return showModalBottomSheet<String>(
      context: context,
      builder: (context) => SafeArea(
        child: RadioGroup<String>(
          groupValue: current,
          onChanged: (value) => Navigator.of(context).pop(value),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Padding(
                padding: const EdgeInsets.all(Space.x16),
                child: Text(l10n.pageRolesChooseFor(name), style: Theme.of(context).textTheme.titleMedium),
              ),
              for (final role in pageRoles)
                RadioListTile<String>(
                  value: role,
                  title: Text(pageRoleLabel(l10n, role)),
                  subtitle: Text(pageRoleDescription(l10n, role)),
                ),
            ],
          ),
        ),
      ),
    );
  }

  Future<void> _manage(PageMember member) async {
    final l10n = L10n.of(context);
    final pages = NexoraScope.of(context).pages;
    final action = await showModalBottomSheet<String>(
      context: context,
      builder: (context) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            ListTile(
              leading: const Icon(Icons.swap_vert),
              title: Text(l10n.pageRolesChange),
              onTap: () => Navigator.of(context).pop('change'),
            ),
            ListTile(
              leading: const Icon(Icons.person_remove_outlined),
              title: Text(l10n.pageRolesRemove),
              subtitle: Text(l10n.pageRolesRemoveBody),
              onTap: () => Navigator.of(context).pop('remove'),
            ),
          ],
        ),
      ),
    );
    if (action == null || !mounted) return;
    if (action == 'change') {
      final role = await _chooseRole(current: member.role, name: member.title);
      if (role == null || role == member.role || !mounted) return;
      await _run(
        () => pages.assignRole(widget.pageId, userId: member.userId, role: role),
        l10n.pageRolesGranted(member.title, pageRoleLabel(l10n, role)),
      );
    } else {
      final ok = await confirmDestructive(
        context,
        title: l10n.pageRolesRemoveConfirm(member.title),
        message: l10n.pageRolesRemoveBody,
        confirmLabel: l10n.actionRemove,
      );
      if (!ok || !mounted) return;
      await _run(() async {
        await pages.revokeRole(widget.pageId, member.userId);
        return null;
      }, l10n.pageRolesRemoved(member.title));
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final viewerId = NexoraScope.of(context).session.me?.userId;
    final page = _page;
    final isAdmin = page?.isAdmin ?? false;

    return Scaffold(
      appBar: AppBar(title: Text(l10n.pageRolesTitle)),
      floatingActionButton: isAdmin
          ? FloatingActionButton.extended(
              onPressed: _busy ? null : _add,
              icon: const Icon(Icons.person_add_alt),
              label: Text(l10n.pageRolesAdd),
            )
          : null,
      body: _loading
          ? const LoadingState()
          : _error != null
              ? ErrorStateView(error: _error!, onRetry: _load)
              : RefreshIndicator(
                  onRefresh: _load,
                  child: ListView(
                    padding: const EdgeInsetsDirectional.only(bottom: 96),
                    children: [
                      Padding(
                        padding: const EdgeInsets.all(Space.x16),
                        child: Text(
                          isAdmin ? l10n.pageRolesIntro : l10n.pageRolesAdminOnly,
                          style: TextStyle(color: colors.textMuted, height: 1.4),
                        ),
                      ),
                      for (final member in _members)
                        ListTile(
                          minTileHeight: 64,
                          leading: Avatar(label: member.title, seed: member.userId),
                          title: Text(member.title),
                          subtitle: Text(
                            member.userId == viewerId
                                ? l10n.pageRolesYou(pageRoleLabel(l10n, member.role))
                                : pageRoleLabel(l10n, member.role),
                          ),
                          trailing: !isAdmin
                              ? null
                              : IconButton(
                                  // Your own row cannot be changed — the server refuses self-demotion, so the
                                  // control is disabled and the tooltip says why.
                                  onPressed: _busy || member.userId == viewerId ? null : () => _manage(member),
                                  tooltip: member.userId == viewerId
                                      ? l10n.pageRolesCannotChangeSelf
                                      : l10n.pageRolesManage(member.title),
                                  icon: const Icon(Icons.more_vert),
                                ),
                        ),
                    ],
                  ),
                ),
    );
  }
}

String pageRoleLabel(L10n l10n, String role) => switch (role) {
      'ADMIN' => l10n.pageRoleAdmin,
      'EDITOR' => l10n.pageRoleEditor,
      'ANALYST' => l10n.pageRoleAnalyst,
      _ => role,
    };

String pageRoleDescription(L10n l10n, String role) => switch (role) {
      'ADMIN' => l10n.pageRoleAdminBody,
      'EDITOR' => l10n.pageRoleEditorBody,
      _ => l10n.pageRoleAnalystBody,
    };
