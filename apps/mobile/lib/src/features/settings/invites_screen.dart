import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../../core/api_exception.dart';
import '../../core/system_share.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../models/invite.dart';
import '../../services/invite_service.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/l10n_format.dart';
import '../../widgets/paged_list.dart';
import '../../widgets/states.dart';

/// The viewer's invite links: create one, see each link's status and how many people joined through it,
/// and revoke one.
///
/// <b>The link is shown once.</b> Only the token's hash is stored, so the list can never show a link
/// again — the row is the link's record, not the link. Creation therefore ends on a dialogue that holds
/// the link with copy and share, and that is not dismissed by a stray tap outside it.
class InvitesScreen extends StatefulWidget {
  const InvitesScreen({super.key});

  @override
  State<InvitesScreen> createState() => _InvitesScreenState();
}

class _InvitesScreenState extends State<InvitesScreen> {
  final _list = GlobalKey<PagedListViewState<Invite>>();
  final _revoking = <String>{};
  bool _creating = false;

  Future<PageResult<Invite>> _load(Object? cursor) async {
    final page = await NexoraScope.of(context).invites.mine(cursor: cursor as String?);
    return PageResult(page.items, nextCursor: page.nextCursor);
  }

  Future<void> _create() async {
    final l10n = L10n.of(context);
    final options = await showModalBottomSheet<InviteOptions>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (context) => const CreateInviteSheet(),
    );
    if (options == null || !mounted) return;

    setState(() => _creating = true);
    try {
      final created = await NexoraScope.of(context).invites.create(
            maxUses: options.maxUses,
            expiresAt: options.expiresIn == null ? null : DateTime.now().add(options.expiresIn!),
          );
      if (!mounted) return;
      _list.currentState?.prepend(created.invite);
      // Done creating: the spinner must not keep turning behind the dialogue that shows the link.
      setState(() => _creating = false);
      await showDialog<void>(
        context: context,
        barrierDismissible: false,
        builder: (context) => CreatedInviteDialog(link: inviteWebUri(created.token)),
      );
    } on ApiException catch (error) {
      if (!mounted) return;
      final message = error.status == 429
          ? l10n.invitesRateLimited
          : error.fieldMessage('maxUses') ?? error.fieldMessage('expiresAt') ?? error.message;
      showMessage(context, message, isError: true);
    } catch (error) {
      if (mounted) showMessage(context, describeError(error), isError: true);
    } finally {
      if (mounted) setState(() => _creating = false);
    }
  }

  Future<void> _revoke(Invite invite) async {
    final l10n = L10n.of(context);
    final ok = await confirmDestructive(
      context,
      title: l10n.invitesRevokeTitle,
      message: l10n.invitesRevokeBody,
      confirmLabel: l10n.invitesRevoke,
    );
    if (!ok || !mounted) return;

    setState(() => _revoking.add(invite.id));
    try {
      await NexoraScope.of(context).invites.revoke(invite.id);
      if (!mounted) return;
      _list.currentState?.replaceWhere((item) => item.id == invite.id, invite.revoked(DateTime.now()));
      showMessage(context, l10n.invitesRevoked);
    } catch (error) {
      if (mounted) showMessage(context, describeError(error), isError: true);
    } finally {
      if (mounted) setState(() => _revoking.remove(invite.id));
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    return Scaffold(
      appBar: AppBar(title: Text(l10n.invitesTitle)),
      body: PagedListView<Invite>(
        key: _list,
        loader: _load,
        emptyTitle: l10n.invitesEmptyTitle,
        emptyMessage: l10n.invitesEmptyBody,
        emptyIcon: Icons.link,
        separator: Divider(height: 1, color: colors.border),
        header: Padding(
          padding: const EdgeInsets.all(Space.x16),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text(
                l10n.invitesExplainer,
                style: TextStyle(color: colors.textMuted, fontSize: 13, height: 1.45),
              ),
              const SizedBox(height: Space.x12),
              FilledButton.icon(
                onPressed: _creating ? null : _create,
                icon: _creating
                    ? const SizedBox(
                        width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2))
                    : const Icon(Icons.add_link),
                label: Text(l10n.invitesCreate),
              ),
            ],
          ),
        ),
        itemBuilder: (context, invite, index) => InviteTile(
          invite: invite,
          busy: _revoking.contains(invite.id),
          onRevoke: invite.canRevoke ? () => _revoke(invite) : null,
        ),
      ),
    );
  }
}

/// One link's record: when it was made, its status, how many joined, and when it expires.
class InviteTile extends StatelessWidget {
  const InviteTile({super.key, required this.invite, required this.busy, this.onRevoke});

  final Invite invite;
  final bool busy;
  final VoidCallback? onRevoke;

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final uses = invite.maxUses == null
        ? l10n.invitesUsesUnlimited(invite.useCount)
        : l10n.invitesUsesLimited(invite.useCount, invite.maxUses!);
    final expiry = invite.expiresAt == null
        ? l10n.invitesNoExpiry
        : l10n.invitesExpires(dateTimeOf(context, invite.expiresAt!));
    final (statusLabel, statusColor, statusBackground) = switch (invite.status) {
      InviteStatus.active => (l10n.invitesStatusActive, colors.success, colors.successSubtle),
      InviteStatus.revoked => (l10n.invitesStatusRevoked, colors.danger, colors.dangerSubtle),
      InviteStatus.expired => (l10n.invitesStatusExpired, colors.textMuted, null),
      InviteStatus.exhausted => (l10n.invitesStatusExhausted, colors.warning, colors.warningSubtle),
      InviteStatus.unknown => (l10n.invitesStatusUnknown, colors.textMuted, null),
    };

    return ListTile(
      leading: Icon(Icons.link, color: colors.textMuted),
      title: Text(
        l10n.invitesRowTitle(dateTimeOf(context, invite.createdAt)),
        style: const TextStyle(fontSize: 14, fontWeight: FontWeight.w600),
      ),
      subtitle: Padding(
        padding: const EdgeInsets.only(top: Space.x4),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Pill(label: statusLabel, color: statusColor, background: statusBackground),
            const SizedBox(height: Space.x4),
            Text(uses, style: TextStyle(color: colors.text, fontSize: 13)),
            if (invite.status == InviteStatus.active)
              Text(expiry, style: TextStyle(color: colors.textMuted, fontSize: 12)),
          ],
        ),
      ),
      isThreeLine: true,
      trailing: busy
          ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2))
          : onRevoke == null
              ? null
              : OutlinedButton(
                  onPressed: onRevoke,
                  style: OutlinedButton.styleFrom(
                    minimumSize: const Size(0, 34),
                    padding: const EdgeInsets.symmetric(horizontal: Space.x12),
                    textStyle: const TextStyle(fontSize: 13),
                  ),
                  child: Text(l10n.invitesRevoke),
                ),
    );
  }
}

/// What the create sheet asks for. Both optional: a link with neither is unlimited and never expires.
class InviteOptions {
  const InviteOptions({this.maxUses, this.expiresIn});

  final int? maxUses;
  final Duration? expiresIn;
}

/// Max uses and expiry for a new link.
///
/// Expiry is a short list of lifetimes rather than a date picker: the server accepts an hour to a year
/// ahead, and every choice here is inside that, so the sheet cannot offer a value the server refuses.
class CreateInviteSheet extends StatefulWidget {
  const CreateInviteSheet({super.key});

  @override
  State<CreateInviteSheet> createState() => _CreateInviteSheetState();
}

class _CreateInviteSheetState extends State<CreateInviteSheet> {
  static const _maxUsesCeiling = 1000;

  final _maxUses = TextEditingController();
  Duration? _expiresIn;
  String? _maxUsesError;

  @override
  void dispose() {
    _maxUses.dispose();
    super.dispose();
  }

  void _submit() {
    final text = _maxUses.text.trim();
    int? maxUses;
    if (text.isNotEmpty) {
      maxUses = int.tryParse(text);
      if (maxUses == null || maxUses < 1 || maxUses > _maxUsesCeiling) {
        setState(() => _maxUsesError = L10n.of(context).invitesMaxUsesInvalid);
        return;
      }
    }
    Navigator.of(context).pop(InviteOptions(maxUses: maxUses, expiresIn: _expiresIn));
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final choices = <(Duration?, String)>[
      (null, l10n.invitesExpiryNever),
      (const Duration(days: 1), l10n.invitesExpiryDay),
      (const Duration(days: 7), l10n.invitesExpiryWeek),
      (const Duration(days: 30), l10n.invitesExpiryMonth),
    ];
    return Padding(
      padding: EdgeInsets.fromLTRB(
        Space.x16,
        0,
        Space.x16,
        Space.x16 + MediaQuery.viewInsetsOf(context).bottom,
      ),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(l10n.invitesCreateTitle, style: Theme.of(context).textTheme.titleMedium),
          const SizedBox(height: Space.x16),
          TextField(
            controller: _maxUses,
            keyboardType: TextInputType.number,
            inputFormatters: [FilteringTextInputFormatter.digitsOnly],
            decoration: InputDecoration(
              labelText: l10n.invitesMaxUsesLabel,
              helperText: l10n.invitesMaxUsesHelper,
              errorText: _maxUsesError,
            ),
            onChanged: (_) {
              if (_maxUsesError != null) setState(() => _maxUsesError = null);
            },
          ),
          const SizedBox(height: Space.x16),
          DropdownButtonFormField<Duration?>(
            initialValue: _expiresIn,
            decoration: InputDecoration(labelText: l10n.invitesExpiryLabel),
            items: [
              for (final (value, label) in choices)
                DropdownMenuItem<Duration?>(value: value, child: Text(label)),
            ],
            onChanged: (value) => setState(() => _expiresIn = value),
          ),
          const SizedBox(height: Space.x24),
          FilledButton(onPressed: _submit, child: Text(l10n.invitesCreateAction)),
        ],
      ),
    );
  }
}

/// The one time a link is shown: copy, share, done.
class CreatedInviteDialog extends StatelessWidget {
  const CreatedInviteDialog({super.key, required this.link});

  final Uri link;

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    return AlertDialog(
      title: Text(l10n.invitesCreatedTitle),
      content: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(l10n.invitesCreatedOnce, style: TextStyle(color: colors.textMuted, height: 1.4)),
          const SizedBox(height: Space.x12),
          Container(
            width: double.infinity,
            padding: const EdgeInsets.all(Space.x12),
            decoration: BoxDecoration(
              color: colors.surfaceSunken,
              borderRadius: BorderRadius.circular(Radii.md),
            ),
            child: SelectableText(link.toString(), style: const TextStyle(fontSize: 13)),
          ),
        ],
      ),
      actions: [
        TextButton.icon(
          onPressed: () async {
            await Clipboard.setData(ClipboardData(text: link.toString()));
            if (context.mounted) showMessage(context, l10n.invitesCopied);
          },
          icon: const Icon(Icons.copy, size: 18),
          label: Text(l10n.actionCopyLink),
        ),
        Builder(
          builder: (anchor) => TextButton.icon(
            onPressed: () async {
              try {
                await SystemShare.shareUri(link,
                    subject: l10n.invitesTitle, origin: SystemShare.originOf(anchor));
              } catch (error) {
                if (anchor.mounted) showMessage(anchor, describeError(error), isError: true);
              }
            },
            icon: const Icon(Icons.ios_share, size: 18),
            label: Text(l10n.actionShare),
          ),
        ),
        FilledButton(
          onPressed: () => Navigator.of(context).pop(),
          child: Text(l10n.actionDone),
        ),
      ],
    );
  }
}
