import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/conversation.dart';
import '../../models/message.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../widgets/avatar.dart';
import '../../widgets/states.dart';
import '../../theme/brand.dart';

/// Conversation details: members, notifications, and the exits.
///
/// Also the honest place to state that messages are **not** end-to-end encrypted. The server can read
/// them, so a padlock here would be a lie — and brief §19 and §69 both forbid claiming encryption that
/// is not implemented. Transport encryption is real and is described as exactly that.
class GroupDetailsScreen extends StatefulWidget {
  const GroupDetailsScreen({super.key, required this.conversationId});

  final String conversationId;

  @override
  State<GroupDetailsScreen> createState() => _GroupDetailsScreenState();
}

class _GroupDetailsScreenState extends State<GroupDetailsScreen> {
  Conversation? _conversation;
  Object? _error;
  bool _loading = true;
  bool _busy = false;

  String? get _viewerId => NexoraScope.of(context).session.me?.userId;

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
      final conversation = await NexoraScope.of(context).messages.byId(widget.conversationId);
      if (!mounted) return;
      setState(() {
        _conversation = conversation;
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

  Future<void> _run(Future<void> Function() action, {String? success}) async {
    setState(() => _busy = true);
    try {
      await action();
      await _load();
      if (mounted && success != null) showMessage(context, success);
    } catch (error) {
      if (mounted) showMessage(context, describeError(error), isError: true);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _rename() async {
    final conversation = _conversation;
    if (conversation == null) return;
    final l10n = L10n.of(context);
    final controller = TextEditingController(text: conversation.title ?? '');
    final result = await showDialog<String>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text(l10n.groupDetailsNameTitle),
        content: TextField(controller: controller, autofocus: true, maxLength: 80),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(context).pop(),
            child: Text(L10n.of(context).actionCancel),
          ),
          TextButton(
            onPressed: () => Navigator.of(context).pop(controller.text.trim()),
            child: Text(L10n.of(context).actionSave),
          ),
        ],
      ),
    );
    controller.dispose();
    if (result == null || result.isEmpty || !mounted) return;
    await _run(
      () => NexoraScope.of(context).messages.rename(widget.conversationId, result),
      success: l10n.groupDetailsRenamed,
    );
  }

  Future<void> _memberMenu(Participant member, Conversation conversation) async {
    final services = NexoraScope.of(context);
    final l10n = L10n.of(context);
    final viewerId = _viewerId;
    if (member.userId == viewerId) return;

    // An admin cannot remove or demote another admin — the server enforces it, and the control is hidden
    // rather than shown and failing.
    final canManage = conversation.isOwnAdmin && !member.admin;

    final action = await showModalBottomSheet<String>(
      context: context,
      builder: (context) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            ListTile(
              leading: const Icon(Icons.person_outline),
              title: Text(l10n.communityMembersViewProfile),
              onTap: () => Navigator.of(context).pop('profile'),
            ),
            if (canManage) ...[
              ListTile(
                leading: const Icon(Icons.shield_outlined),
                title: Text(l10n.communityMembersMakeAdmin),
                onTap: () => Navigator.of(context).pop('promote'),
              ),
              ListTile(
                leading: const Icon(Icons.person_remove_outlined),
                title: Text(l10n.groupDetailsRemoveFromGroup),
                onTap: () => Navigator.of(context).pop('remove'),
              ),
            ],
          ],
        ),
      ),
    );
    if (action == null || !mounted) return;

    switch (action) {
      case 'profile':
        context.push('/u/${member.handle ?? member.userId}');
      case 'promote':
        await _run(
          () => services.messages.promote(widget.conversationId, member.userId),
          success: l10n.groupDetailsNowAdmin(member.title),
        );
      case 'remove':
        final ok = await confirmDestructive(
          context,
          title: l10n.communityMembersRemoveTitle(member.title),
          message: l10n.groupDetailsRemoveBody,
          confirmLabel: l10n.actionRemove,
          cancelLabel: l10n.actionCancel,
        );
        if (ok) {
          await _run(
            () => services.messages.removeMember(widget.conversationId, member.userId),
            success: l10n.groupDetailsRemoved,
          );
        }
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final conversation = _conversation;
    final viewerId = _viewerId;

    return Scaffold(
      appBar: AppBar(
        title: Text(conversation?.isGroup == true ? l10n.messagesGroupDetails : l10n.groupDetailsTitle),
        actions: [
          if (conversation?.isGroup == true && conversation!.isOwnAdmin)
            IconButton(
              onPressed: _busy ? null : _rename,
              icon: const Icon(Icons.edit_outlined),
              tooltip: l10n.groupDetailsRename,
            ),
        ],
      ),
      body: _loading
          ? const LoadingState()
          : _error != null
              ? ErrorStateView(error: _error!, onRetry: _load)
              : conversation == null
                  ? EmptyStateView(
                      title: l10n.communitySettingsUnavailableTitle,
                      message: l10n.groupDetailsUnavailableBody,
                    )
                  : ListView(
                      children: [
                        SettingsSection(
                          title: l10n.settingsNotifications,
                          children: [
                            SwitchListTile(
                              value: conversation.muted,
                              onChanged: _busy
                                  ? null
                                  : (value) => _run(
                                        () => NexoraScope.of(context)
                                            .messages
                                            .setMuted(widget.conversationId, muted: value),
                                      ),
                              title: Text(l10n.groupDetailsMute),
                              subtitle: Text(l10n.groupDetailsMuteBody),
                            ),
                          ],
                        ),
                        SettingsSection(
                          title: conversation.isGroup
                              ? l10n.countMembers(
                                  conversation.participants.where((p) => !p.left).length)
                              : l10n.searchFilterPeople,
                          children: [
                            for (final member
                                in conversation.participants.where((p) => !p.left))
                              ListTile(
                                onTap: _busy ? null : () => _memberMenu(member, conversation),
                                leading: Avatar(label: member.title, seed: member.userId, size: 36),
                                title: Text(
                                  member.userId == viewerId ? l10n.groupDetailsYou(member.title) : member.title,
                                  style: const TextStyle(fontSize: 14),
                                ),
                                subtitle: member.handle == null
                                    ? null
                                    : Text('@${member.handle}',
                                        style: TextStyle(color: colors.textMuted, fontSize: 12)),
                                trailing: member.admin
                                    ? Pill(label: l10n.pageRoleAdmin)
                                    : null,
                              ),
                            if (conversation.isGroup && conversation.isOwnAdmin)
                              ListTile(
                                onTap: _busy ? null : () => context.push('/messages/new'),
                                leading: Icon(Icons.person_add_alt_outlined, color: colors.accent),
                                title: Text(
                                  l10n.messagesAddPeople,
                                  style: TextStyle(color: colors.accent, fontSize: 14),
                                ),
                              ),
                          ],
                        ),
                        SettingsSection(
                          title: l10n.settingsPrivacy,
                          footnote: l10n.groupDetailsPrivacyFootnote(Brand.name),
                          children: [
                            ListTile(
                              leading: Icon(Icons.lock_outline, color: colors.textMuted),
                              title: Text(l10n.messagesNoEncryption,
                                  style: const TextStyle(fontSize: 14)),
                            ),
                          ],
                        ),
                        if (conversation.isGroup)
                          SettingsSection(
                            children: [
                              ListTile(
                                onTap: _busy
                                    ? null
                                    : () async {
                                        final ok = await confirmDestructive(
                                          context,
                                          title: l10n.groupDetailsLeaveTitle,
                                          message: l10n.groupDetailsLeaveBody,
                                          confirmLabel: l10n.actionLeave,
                                          cancelLabel: l10n.actionCancel,
                                        );
                                        if (!ok || !context.mounted) return;
                                        final messages = NexoraScope.of(context).messages;
                                        try {
                                          await messages.leave(widget.conversationId);
                                          if (!context.mounted) return;
                                          context.go('/messages');
                                        } catch (error) {
                                          if (context.mounted) {
                                            showMessage(context, describeError(error), isError: true);
                                          }
                                        }
                                      },
                                leading: Icon(Icons.logout, color: colors.danger),
                                title: Text(
                                  l10n.messagesLeaveGroup,
                                  style: TextStyle(color: colors.danger, fontSize: 14),
                                ),
                              ),
                            ],
                          ),
                        const SizedBox(height: Space.x32),
                      ],
                    ),
    );
  }
}
