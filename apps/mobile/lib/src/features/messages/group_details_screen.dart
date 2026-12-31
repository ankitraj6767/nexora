import 'dart:async';

import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/conversation.dart';
import '../../models/message.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../widgets/avatar.dart';
import '../../widgets/states.dart';
import '../../widgets/step_up.dart';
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

  late final Services _services;
  late final String? _owner;
  late final int _session;
  StreamSubscription<void>? _scopeChanges;
  Timer? _muteExpiry;
  bool _retired = false;
  int _loadGeneration = 0;

  String? get _viewerId => _owner;
  bool get _ownsScope =>
      !_retired &&
      _owner != null &&
      _owner == _services.session.profileCacheOwner &&
      _session == _services.api.sessionGeneration;

  bool _canAct(Conversation? conversation) =>
      _ownsScope &&
      conversation != null &&
      conversation.id == widget.conversationId &&
      !conversation.isIncomingRequest &&
      (!conversation.isGroup ||
          const ['ADMIN', 'MEMBER'].contains(conversation.ownRole));

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _owner = _services.session.profileCacheOwner;
    _session = _services.api.sessionGeneration;
    _services.session.addListener(_retireScope);
    _scopeChanges = _services.api.credentialEpochChanges.listen(
      (_) => _retireScope(),
    );
    _load();
  }

  @override
  void dispose() {
    _scopeChanges?.cancel();
    _services.session.removeListener(_retireScope);
    _muteExpiry?.cancel();
    super.dispose();
  }

  void _retireScope() {
    if (!mounted || _retired || _ownsScope) return;
    _retired = true;
    ++_loadGeneration;
    _muteExpiry?.cancel();
    setState(() {
      _conversation = null;
      _error = null;
      _loading = false;
      _busy = false;
    });
  }

  Future<void> _load() async {
    if (!_ownsScope) return;
    final generation = ++_loadGeneration;
    bool current() => mounted && _ownsScope && generation == _loadGeneration;
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final conversation = await _services.messages.ownedDetails(
        widget.conversationId,
      );
      if (!current()) return;
      if (conversation.id != widget.conversationId ||
          (!conversation.isIncomingRequest && !_canAct(conversation))) {
        throw StateError('Conversation details unavailable.');
      }
      setState(() {
        _conversation = conversation;
        _loading = false;
      });
      _muteExpiry?.cancel();
      final until = conversation.mutedUntil;
      if (until != null && until.isAfter(DateTime.now())) {
        _muteExpiry = Timer(until.difference(DateTime.now()), () {
          if (mounted && _ownsScope) setState(() {});
        });
      }
    } catch (error) {
      if (!current()) return;
      setState(() {
        _conversation = null;
        _error = error;
        _loading = false;
      });
    }
  }

  Future<void> _run(Future<void> Function() action, {String? success}) async {
    if (!_canAct(_conversation) || _busy) return;
    setState(() => _busy = true);
    try {
      await action();
      if (!mounted || !_ownsScope) return;
      await _load();
      if (mounted && _ownsScope && success != null) {
        showMessage(context, success);
      }
    } catch (error) {
      if (mounted && _ownsScope) {
        showMessage(context, describeError(error), isError: true);
      }
    } finally {
      if (mounted && _ownsScope) setState(() => _busy = false);
    }
  }

  Widget _retiredDialog(BuildContext context) => AlertDialog(
    content: Text(L10n.of(context).stateErrorGeneric),
    actions: [
      TextButton(
        onPressed: () => Navigator.of(context).pop(),
        child: Text(L10n.of(context).actionCancel),
      ),
    ],
  );

  Future<bool> _confirmGroupAction(
    SensitiveActionScope scope, {
    required String title,
    required String message,
    required String confirmLabel,
  }) async {
    if (!scope.current || !_ownsScope) return false;
    final l10n = L10n.of(context);
    final colors = context.colors;
    final result = await showDialog<bool>(
      context: context,
      builder: (context) => ScopedSensitiveContent(
        scope: scope,
        retired: _retiredDialog(context),
        child: AlertDialog(
          title: Text(title),
          content: Text(message),
          actions: [
            TextButton(
              onPressed: () => Navigator.of(context).pop(false),
              child: Text(l10n.actionCancel),
            ),
            TextButton(
              onPressed: () {
                if (scope.current) Navigator.of(context).pop(true);
              },
              style: TextButton.styleFrom(foregroundColor: colors.danger),
              child: Text(confirmLabel),
            ),
          ],
        ),
      ),
    );
    return mounted && _ownsScope && scope.current && result == true;
  }

  Future<void> _rename() async {
    final conversation = _conversation;
    final scope = SensitiveActionScope(_services);
    if (!_canAct(conversation) ||
        conversation?.isOwnAdmin != true ||
        !scope.current) {
      return;
    }
    final l10n = L10n.of(context);
    var draft = conversation!.title ?? '';
    final result = await showDialog<String>(
      context: context,
      builder: (context) => ScopedSensitiveContent(
        scope: scope,
        retired: _retiredDialog(context),
        child: AlertDialog(
          title: Text(l10n.groupDetailsNameTitle),
          content: TextFormField(
            initialValue: draft,
            autofocus: true,
            maxLength: 80,
            onChanged: (value) => draft = value,
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.of(context).pop(),
              child: Text(l10n.actionCancel),
            ),
            TextButton(
              onPressed: () {
                if (scope.current) Navigator.of(context).pop(draft.trim());
              },
              child: Text(l10n.actionSave),
            ),
          ],
        ),
      ),
    );
    if (result == null ||
        result.isEmpty ||
        !mounted ||
        !scope.current ||
        !_ownsScope ||
        !identical(_conversation, conversation)) {
      return;
    }
    await _run(
      () => _services.messages.rename(widget.conversationId, result),
      success: l10n.groupDetailsRenamed,
    );
  }

  Future<void> _memberMenu(
    Participant member,
    Conversation conversation,
  ) async {
    final scope = SensitiveActionScope(_services);
    if (!_canAct(conversation) ||
        !scope.current ||
        member.userId == _viewerId ||
        member.left ||
        !identical(_conversation, conversation)) {
      return;
    }
    final l10n = L10n.of(context);
    final canManage =
        conversation.isGroup && conversation.isOwnAdmin && !member.admin;
    final action = await showModalBottomSheet<String>(
      context: context,
      builder: (context) => ScopedSensitiveContent(
        scope: scope,
        retired: SafeArea(
          child: TextButton(
            onPressed: () => Navigator.of(context).pop(),
            child: Text(l10n.actionCancel),
          ),
        ),
        child: SafeArea(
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
      ),
    );
    if (action == null ||
        !mounted ||
        !scope.current ||
        !_canAct(_conversation) ||
        !identical(_conversation, conversation)) {
      return;
    }
    switch (action) {
      case 'profile':
        context.push('/u/${member.handle ?? member.userId}');
      case 'promote':
        if (canManage) {
          await _run(
            () => _services.messages.promote(
              widget.conversationId,
              member.userId,
            ),
            success: l10n.groupDetailsNowAdmin(member.title),
          );
        }
      case 'remove':
        if (!canManage) return;
        final ok = await _confirmGroupAction(
          scope,
          title: l10n.communityMembersRemoveTitle(member.title),
          message: l10n.groupDetailsRemoveBody,
          confirmLabel: l10n.actionRemove,
        );
        if (ok && identical(_conversation, conversation)) {
          await _run(
            () => _services.messages.removeMember(
              widget.conversationId,
              member.userId,
            ),
            success: l10n.groupDetailsRemoved,
          );
        }
    }
  }

  Future<void> _addPeople(Conversation conversation) async {
    if (!_canAct(conversation) || !conversation.isOwnAdmin || _busy) return;
    final result = await context.push<GroupMembershipReceipt>(
      '/messages/${conversation.id}/details/add',
    );
    if (!mounted ||
        !_ownsScope ||
        result == null ||
        result.conversation.id != conversation.id) {
      return;
    }
    final words = L10n.of(context);
    await _load();
    if (mounted && _ownsScope) {
      showMessage(
        context,
        result.omittedMembers > 0
            ? words.groupMembersOmitted(result.omittedMembers)
            : words.groupMembersAdded,
      );
    }
  }

  Future<void> _mute(bool enabled, Conversation conversation) async {
    if (!_canAct(conversation) || _busy) return;
    final scope = SensitiveActionScope(_services);
    if (!scope.current) return;
    DateTime? until;
    if (enabled) {
      final words = L10n.of(context);
      final duration = await showDialog<Duration>(
        context: context,
        builder: (context) => ScopedSensitiveContent(
          scope: scope,
          retired: _retiredDialog(context),
          child: SimpleDialog(
            title: Text(words.groupMuteDurationTitle),
            children: [
              for (final (label, duration) in [
                (words.groupMuteAnHour, const Duration(hours: 1)),
                (words.groupMuteADay, const Duration(days: 1)),
                (words.groupMuteAWeek, const Duration(days: 7)),
              ])
                SimpleDialogOption(
                  onPressed: () {
                    if (scope.current) Navigator.of(context).pop(duration);
                  },
                  child: Text(label),
                ),
            ],
          ),
        ),
      );
      if (duration == null || !mounted || !scope.current || !_ownsScope) return;
      until = DateTime.now().add(duration);
    }
    if (!identical(_conversation, conversation)) return;
    await _run(
      () => _services.messages.setMuted(
        conversation.id,
        muted: enabled,
        until: until,
      ),
    );
  }

  Future<void> _leave(Conversation conversation) async {
    if (!_canAct(conversation) || !conversation.isGroup || _busy) return;
    final scope = SensitiveActionScope(_services);
    final words = L10n.of(context);
    final ok = await _confirmGroupAction(
      scope,
      title: words.groupDetailsLeaveTitle,
      message: words.groupDetailsLeaveBody,
      confirmLabel: words.actionLeave,
    );
    if (!ok || !identical(_conversation, conversation) || !mounted) return;
    setState(() => _busy = true);
    try {
      await _services.messages.leave(conversation.id);
      if (!mounted || !_ownsScope) return;
      context.go('/messages');
    } catch (error) {
      if (mounted && _ownsScope) {
        setState(() => _busy = false);
        showMessage(context, describeError(error), isError: true);
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final conversation = _ownsScope ? _conversation : null;
    final viewerId = _viewerId;
    final mutedUntil = conversation?.mutedUntil;
    final muted = mutedUntil != null && mutedUntil.isAfter(DateTime.now());

    return Scaffold(
      appBar: AppBar(
        title: Text(
          conversation?.isGroup == true
              ? l10n.messagesGroupDetails
              : l10n.groupDetailsTitle,
        ),
        actions: [
          if (conversation?.isGroup == true && conversation!.isOwnAdmin)
            IconButton(
              onPressed: _busy ? null : _rename,
              icon: const Icon(Icons.edit_outlined),
              tooltip: l10n.groupDetailsRename,
            ),
        ],
      ),
      body: !_ownsScope
          ? Center(
              child: FilledButton(
                onPressed: () => context.go('/messages'),
                child: Text(l10n.navMessages),
              ),
            )
          : _loading
          ? const LoadingState()
          : _error != null
          ? ErrorStateView(error: _error!, onRetry: _load)
          : conversation == null
          ? EmptyStateView(
              title: l10n.communitySettingsUnavailableTitle,
              message: l10n.groupDetailsUnavailableBody,
            )
          : conversation.isIncomingRequest
          ? EmptyStateView(
              title: l10n.messagesRequests,
              message: l10n.messagesRequestExplainer,
              icon: Icons.mark_email_unread_outlined,
              action: FilledButton(
                onPressed: () => context.go('/messages/requests'),
                child: Text(l10n.messagesRequests),
              ),
            )
          : ListView(
              children: [
                SettingsSection(
                  title: l10n.settingsNotifications,
                  children: [
                    Material(
                      type: MaterialType.transparency,
                      child: SwitchListTile(
                        value: muted,
                        onChanged: _busy
                            ? null
                            : (value) => _mute(value, conversation),
                        title: Text(l10n.groupDetailsMute),
                        subtitle: Text(
                          muted
                              ? l10n.groupMuteUntil(
                                  DateFormat.yMMMd(
                                    Localizations.localeOf(
                                      context,
                                    ).toLanguageTag(),
                                  ).add_jm().format(mutedUntil.toLocal()),
                                )
                              : l10n.groupDetailsMuteBody,
                        ),
                      ),
                    ),
                  ],
                ),
                SettingsSection(
                  title: conversation.isGroup
                      ? l10n.countMembers(
                          conversation.participants
                              .where((p) => !p.left)
                              .length,
                        )
                      : l10n.searchFilterPeople,
                  children: [
                    for (final member in conversation.participants.where(
                      (p) => !p.left,
                    ))
                      Material(
                        type: MaterialType.transparency,
                        child: ListTile(
                          onTap: _busy
                              ? null
                              : () => _memberMenu(member, conversation),
                          leading: Avatar(
                            label: member.title,
                            seed: member.userId,
                            size: 36,
                          ),
                          title: Text(
                            member.userId == viewerId
                                ? l10n.groupDetailsYou(member.title)
                                : member.title,
                            style: const TextStyle(fontSize: 14),
                          ),
                          subtitle: member.handle == null
                              ? null
                              : Text(
                                  '@${member.handle}',
                                  style: TextStyle(
                                    color: colors.textMuted,
                                    fontSize: 12,
                                  ),
                                ),
                          trailing: member.admin
                              ? Pill(label: l10n.pageRoleAdmin)
                              : null,
                        ),
                      ),
                    if (conversation.isGroup && conversation.isOwnAdmin)
                      Material(
                        type: MaterialType.transparency,
                        child: ListTile(
                          onTap: _busy ? null : () => _addPeople(conversation),
                          leading: Icon(
                            Icons.person_add_alt_outlined,
                            color: colors.accent,
                          ),
                          title: Text(
                            l10n.messagesAddPeople,
                            style: TextStyle(
                              color: colors.accent,
                              fontSize: 14,
                            ),
                          ),
                        ),
                      ),
                  ],
                ),
                if (conversation.isGroup && _canAct(conversation))
                  SettingsSection(
                    children: [
                      Material(
                        type: MaterialType.transparency,
                        child: ListTile(
                          leading: const Icon(Icons.perm_media_outlined),
                          title: Text(l10n.groupMediaTitle),
                          onTap: _busy
                              ? null
                              : () {
                                  if (mounted &&
                                      _canAct(_conversation) &&
                                      identical(conversation, _conversation) &&
                                      ModalRoute.isCurrentOf(context) !=
                                          false) {
                                    context.push(
                                      '/messages/${widget.conversationId}/details/media',
                                    );
                                  }
                                },
                        ),
                      ),
                    ],
                  ),
                SettingsSection(
                  title: l10n.settingsPrivacy,
                  footnote: l10n.groupDetailsPrivacyFootnote(Brand.name),
                  children: [
                    ListTile(
                      leading: Icon(
                        Icons.lock_outline,
                        color: colors.textMuted,
                      ),
                      title: Text(
                        l10n.messagesNoEncryption,
                        style: const TextStyle(fontSize: 14),
                      ),
                    ),
                  ],
                ),
                if (conversation.isGroup)
                  SettingsSection(
                    children: [
                      Material(
                        type: MaterialType.transparency,
                        child: ListTile(
                          onTap: _busy ? null : () => _leave(conversation),
                          leading: Icon(Icons.logout, color: colors.danger),
                          title: Text(
                            l10n.messagesLeaveGroup,
                            style: TextStyle(
                              color: colors.danger,
                              fontSize: 14,
                            ),
                          ),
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
