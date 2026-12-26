import 'dart:async';

import 'package:flutter/material.dart';
import 'package:intl/intl.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/appeal.dart';
import '../../models/settings.dart';
import '../../services/services.dart';
import '../../services/session_controller.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../widgets/states.dart';

/// Account standing and appeals: `GET /account-status`, `GET /appeals`, `POST /appeals`.
///
/// Replaces the old "appeals can be filed from the web app" pointer. The person sees what is limited and
/// why, and can appeal each appealable decision from here — once. A decision that already has an appeal
/// shows that appeal's status instead of a second Appeal button, because the server accepts one appeal per
/// decision and a button that can only fail is not a control.
///
/// Not optimistic anywhere: an appeal is a request to a person, and "sent" must mean the server has it and
/// a review deadline exists — which is why the deadline it returns is what the confirmation shows.
class StandingScreen extends StatefulWidget {
  const StandingScreen({super.key});

  @override
  State<StandingScreen> createState() => _StandingScreenState();
}

typedef _StandingScope = ({
  Services services,
  String actor,
  int epoch,
  int session,
});

class _StandingScreenState extends State<StandingScreen> {
  AccountStatus? _status;
  OwnAppealHistory? _appeals;
  _StandingScope? _loadedScope;
  _StandingScope? _errorScope;
  _StandingScope? _observedScope;
  late final Services _services;
  StreamSubscription<void>? _credentials;
  int _loadGeneration = 0;
  bool _appealsLoading = false;
  Object? _error;
  bool _loading = true;

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _services.session.addListener(_retireScope);
    _credentials = _services.api.credentialEpochChanges.listen(
      (_) => _retireScope(),
    );
    _load();
  }

  @override
  void dispose() {
    _services.session.removeListener(_retireScope);
    _credentials?.cancel();
    super.dispose();
  }

  void _retireScope() {
    if (!mounted || _observedScope == _scope()) return;
    _observedScope = _scope();
    _loadGeneration++;
    setState(() {
      _status = null;
      _appeals = null;
      _loadedScope = null;
      _error = null;
      _errorScope = null;
      _appealsLoading = false;
      _loading = false;
    });
  }

  _StandingScope? _scope() {
    final services = _services;
    final actor = services.session.profileCacheOwner;
    if (actor == null ||
        actor != services.session.me?.userId ||
        !services.session.isValidated ||
        services.session.status != AuthStatus.signedIn ||
        !services.api.hasSession) {
      return null;
    }
    return (
      services: services,
      actor: actor,
      epoch: services.api.credentialEpoch,
      session: services.api.sessionGeneration,
    );
  }

  Future<void> _load() async {
    final scope = _scope();
    _observedScope = scope;
    final generation = ++_loadGeneration;
    setState(() {
      _loading = scope != null;
      _appealsLoading = false;
      _status = null;
      _appeals = null;
      _loadedScope = null;
      _errorScope = null;
      _error = null;
    });
    if (scope == null) return;

    try {
      final results = await Future.wait<Object?>([
        scope.services.account.status(),
        scope.services.moderation.ownAppealHistory(),
      ]);
      if (!mounted || generation != _loadGeneration) return;
      final current = _scope();
      setState(() {
        _loading = false;
        if (scope != current) return;
        _status = results[0] as AccountStatus;
        _appeals = results[1] as OwnAppealHistory?;
        _loadedScope = scope;
      });
    } catch (error) {
      if (!mounted || generation != _loadGeneration) return;
      final current = _scope();
      setState(() {
        if (scope == current) {
          _error = error;
          _errorScope = scope;
        }
        _loading = false;
      });
    }
  }

  Future<void> _retryAppeals() async {
    final scope = _scope();
    if (_appealsLoading || scope == null || scope != _loadedScope) return;
    final generation = ++_loadGeneration;
    setState(() {
      _appealsLoading = true;
      _appeals = null;
    });
    final history = await scope.services.moderation.ownAppealHistory();
    if (!mounted || generation != _loadGeneration) return;
    final current = _scope();
    setState(() {
      _appealsLoading = false;
      if (scope == current) _appeals = history;
    });
  }

  Future<void> _appeal(EnforcementNotice notice) async {
    final scope = _scope();
    if (scope == null || scope != _loadedScope || notice.decisionId == null) {
      return;
    }
    final filed = await showModalBottomSheet<FiledAppeal>(
      context: context,
      isScrollControlled: true,
      builder: (context) => AppealForm(
        decisionId: notice.decisionId!,
        expectedOwner: scope.actor,
        expectedEpoch: scope.epoch,
        expectedSession: scope.session,
      ),
    );
    if (filed == null ||
        !mounted ||
        _scope() != scope ||
        _loadedScope != scope) {
      return;
    }
    final l10n = L10n.of(context);
    showMessage(
      context,
      filed.slaDeadline == null
          ? l10n.appealSent
          : l10n.appealSentWithDeadline(formatDay(context, filed.slaDeadline!)),
    );
    await _load();
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: NexoraScope.of(context).session,
    builder: (context, _) => _content(context),
  );

  Widget _content(BuildContext context) {
    final l10n = L10n.of(context);
    final current = _scope();
    final currentView = current != null && current == _loadedScope;
    final status = currentView ? _status : null;
    final history = currentView ? _appeals : null;
    final error = current == _errorScope ? _error : null;
    return Scaffold(
      appBar: AppBar(title: Text(l10n.standingTitle)),
      body: _loading
          ? const LoadingState()
          : error != null
          ? ErrorStateView(error: error, onRetry: _load)
          : RefreshIndicator(
              onRefresh: _load,
              child: ListView(
                padding: const EdgeInsetsDirectional.only(bottom: Space.x32),
                children: [
                  if (status != null) _summary(context, status),
                  if (status != null && status.notices.isNotEmpty)
                    SettingsSection(
                      title: l10n.standingDecisions,
                      children: [
                        for (final notice in status.notices)
                          _notice(context, notice, history),
                      ],
                    ),
                  SettingsSection(
                    title: l10n.appealsTitle,
                    children: [
                      if (_appealsLoading && currentView)
                        const LinearProgressIndicator()
                      else if (history == null)
                        Padding(
                          padding: const EdgeInsets.all(Space.x16),
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(l10n.appealsReadUnavailable),
                              TextButton(
                                key: const Key('own-appeals-retry'),
                                onPressed: currentView ? _retryAppeals : _load,
                                child: Text(l10n.actionRetry),
                              ),
                            ],
                          ),
                        )
                      else if (history.rows.isEmpty)
                        ListTile(
                          title: Text(l10n.appealsNone),
                          subtitle: Text(l10n.appealsNoneBody),
                        )
                      else ...[
                        if (history.mayHaveOlder)
                          Padding(
                            padding: const EdgeInsets.all(Space.x16),
                            child: Text(l10n.appealsRecentOnly),
                          ),
                        for (final appeal in history.rows)
                          _AppealTile(appeal: appeal),
                      ],
                    ],
                  ),
                ],
              ),
            ),
    );
  }

  Widget _summary(BuildContext context, AccountStatus status) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final good = status.inGoodStanding;
    return Container(
      margin: const EdgeInsets.all(Space.x16),
      padding: const EdgeInsets.all(Space.x16),
      decoration: BoxDecoration(
        color: good ? colors.successSubtle : colors.warningSubtle,
        borderRadius: BorderRadius.circular(Radii.lg),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Icon(
                good ? Icons.verified_user_outlined : Icons.gavel_outlined,
                color: good ? colors.success : colors.warning,
              ),
              const SizedBox(width: Space.x8),
              Expanded(
                child: Semantics(
                  header: true,
                  child: Text(
                    good ? l10n.standingGood : l10n.standingLimited,
                    style: const TextStyle(
                      fontWeight: FontWeight.w600,
                      fontSize: 16,
                    ),
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: Space.x8),
          Text(
            status.activeStrikes == 0
                ? l10n.standingNoStrikes
                : l10n.standingStrikes(status.activeStrikes),
            style: TextStyle(color: colors.textMuted, height: 1.4),
          ),
          if (status.nextStrikeExpiry != null)
            Text(
              l10n.standingNextExpiry(
                formatDay(context, status.nextStrikeExpiry!),
              ),
              style: TextStyle(color: colors.textMuted, height: 1.4),
            ),
          for (final restriction in status.restrictions)
            Padding(
              padding: const EdgeInsetsDirectional.only(top: Space.x6),
              child: Text(
                restriction.expiresAt == null
                    ? '• ${capabilityLabel(l10n, restriction.capability)}'
                    : '• ${l10n.standingRestrictionUntil(capabilityLabel(l10n, restriction.capability), formatDay(context, restriction.expiresAt!))}',
                style: const TextStyle(height: 1.4),
              ),
            ),
        ],
      ),
    );
  }

  Widget _notice(
    BuildContext context,
    EnforcementNotice notice,
    OwnAppealHistory? history,
  ) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final existing = history?.rows
        .where((row) => row.decisionId == notice.decisionId)
        .firstOrNull;
    final canAppeal =
        notice.appealable && notice.decisionId != null && existing == null;
    final priorAppealUnverified =
        canAppeal && (history == null || history.mayHaveOlder);
    final displayedScope = _loadedScope;
    final guidance = notice.ownerQuarantineGuidance;

    return Padding(
      padding: const EdgeInsets.symmetric(
        horizontal: Space.x16,
        vertical: Space.x12,
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            notice.reason?.isNotEmpty == true
                ? notice.reason!
                : l10n.standingNoReason,
            style: const TextStyle(fontWeight: FontWeight.w500, height: 1.4),
          ),
          const SizedBox(height: Space.x4),
          Text(
            [
              if (notice.policyRule != null) notice.policyRule!,
              if (notice.createdAt != null)
                formatDay(context, notice.createdAt!),
              if (notice.expiresAt != null)
                l10n.standingExpires(formatDay(context, notice.expiresAt!)),
            ].join(' · '),
            style: TextStyle(color: colors.textMuted, fontSize: 12),
          ),
          if (guidance != null) ...[
            const SizedBox(height: Space.x12),
            Text(
              l10n.standingQuarantineOwnerHeading,
              style: const TextStyle(fontWeight: FontWeight.w600),
            ),
            const SizedBox(height: Space.x6),
            Text(
              l10n.standingQuarantineExplanation,
              style: TextStyle(color: colors.textMuted, fontSize: 12),
            ),
            Text(
              guidance.explanation,
              key: const Key('standing-quarantine-explanation'),
            ),
            const SizedBox(height: Space.x6),
            Text(
              l10n.standingQuarantineRemediation,
              style: TextStyle(color: colors.textMuted, fontSize: 12),
            ),
            Text(
              guidance.remediation,
              key: const Key('standing-quarantine-remediation'),
            ),
          ],
          const SizedBox(height: Space.x8),
          if (existing != null)
            Pill(
              label: appealStatusLabel(l10n, existing),
              color: existing.reversed ? colors.success : colors.accentText,
              background: existing.reversed
                  ? colors.successSubtle
                  : colors.accentSubtle,
            )
          else if (canAppeal) ...[
            if (priorAppealUnverified)
              Text(l10n.appealDecisionHistoryUnverified),
            OutlinedButton.icon(
              onPressed: () {
                if (displayedScope != null &&
                    displayedScope == _loadedScope &&
                    displayedScope == _scope()) {
                  _appeal(notice);
                }
              },
              style: OutlinedButton.styleFrom(minimumSize: const Size(0, 48)),
              icon: const Icon(Icons.how_to_vote_outlined, size: 18),
              label: Text(l10n.appealAction),
            ),
          ] else
            // Said rather than hidden: somebody looking for the Appeal button deserves to know it is not
            // missing by accident.
            Text(
              l10n.appealNotAvailable,
              style: TextStyle(color: colors.textSubtle, fontSize: 12),
            ),
        ],
      ),
    );
  }
}

class _AppealTile extends StatelessWidget {
  const _AppealTile({required this.appeal});

  final Appeal appeal;

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final lines = <String>[
      if (appeal.createdAt != null)
        l10n.appealFiledOn(formatDay(context, appeal.createdAt!)),
      if (!appeal.isDecided && appeal.slaDeadline != null)
        l10n.appealDueBy(formatDay(context, appeal.slaDeadline!)),
      if (appeal.outcomeNote?.isNotEmpty == true) appeal.outcomeNote!,
    ];
    return ListTile(
      leading: Icon(
        appeal.isDecided
            ? (appeal.reversed
                  ? Icons.check_circle_outline
                  : Icons.cancel_outlined)
            : Icons.hourglass_top,
        color: appeal.reversed ? colors.success : colors.textMuted,
      ),
      title: Text(appealStatusLabel(l10n, appeal)),
      subtitle: lines.isEmpty ? null : Text(lines.join('\n')),
      isThreeLine: lines.length > 1,
    );
  }
}

/// The appeal form: an optional category and an optional statement, then `POST /appeals`.
///
/// Pops with the [FiledAppeal] on success. On failure the text stays in the field, because an appeal is
/// often the most carefully written thing a person sends us.
class AppealForm extends StatefulWidget {
  const AppealForm({
    super.key,
    required this.decisionId,
    required this.expectedOwner,
    required this.expectedEpoch,
    required this.expectedSession,
  });

  final String decisionId;
  final String expectedOwner;
  final int expectedEpoch;
  final int expectedSession;

  @override
  State<AppealForm> createState() => _AppealFormState();
}

class _AppealFormState extends State<AppealForm> {
  final _statement = TextEditingController();
  String? _reason;
  bool _sending = false;
  String? _error;
  late final Services _services;
  StreamSubscription<void>? _credentials;

  bool get _current =>
      _services.session.profileCacheOwner == widget.expectedOwner &&
      _services.session.isValidated &&
      _services.session.status == AuthStatus.signedIn &&
      _services.api.hasSession &&
      _services.api.credentialEpoch == widget.expectedEpoch &&
      _services.api.sessionGeneration == widget.expectedSession;

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _services.session.addListener(_retire);
    _credentials = _services.api.credentialEpochChanges.listen(
      (_) => _retire(),
    );
  }

  void _retire() {
    if (!mounted || _current) return;
    _statement.clear();
    setState(() {
      _reason = null;
      _sending = false;
      _error = null;
    });
  }

  @override
  void dispose() {
    _services.session.removeListener(_retire);
    _credentials?.cancel();
    _statement.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    if (!_current || _sending) return;
    setState(() {
      _sending = true;
      _error = null;
    });
    try {
      final filed = await _services.moderation.appeal(
        decisionId: widget.decisionId,
        statement: _statement.text,
        structuredReason: _reason,
      );
      if (mounted && _current) Navigator.of(context).pop(filed);
    } catch (error) {
      if (!mounted || !_current) return;
      setState(() {
        _sending = false;
        _error = describeError(error);
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    return Padding(
      padding: EdgeInsetsDirectional.only(
        start: Space.x16,
        end: Space.x16,
        top: Space.x16,
        bottom: MediaQuery.of(context).viewInsets.bottom + Space.x16,
      ),
      child: SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Semantics(
              header: true,
              child: Text(
                l10n.appealFormTitle,
                style: Theme.of(context).textTheme.titleLarge,
              ),
            ),
            const SizedBox(height: Space.x8),
            Text(
              l10n.appealFormBody,
              style: TextStyle(color: colors.textMuted, height: 1.4),
            ),
            const SizedBox(height: Space.x16),
            DropdownButtonFormField<String>(
              initialValue: _reason,
              isExpanded: true,
              decoration: InputDecoration(labelText: l10n.appealReasonLabel),
              items: [
                for (final reason in appealReasons)
                  DropdownMenuItem(
                    value: reason,
                    child: Text(appealReasonLabel(l10n, reason)),
                  ),
              ],
              onChanged: _sending || !_current
                  ? null
                  : (value) => setState(() => _reason = value),
            ),
            const SizedBox(height: Space.x12),
            TextField(
              controller: _statement,
              enabled: !_sending && _current,
              minLines: 3,
              maxLines: 8,
              maxLength: 2000,
              textCapitalization: TextCapitalization.sentences,
              decoration: InputDecoration(
                labelText: l10n.appealStatementLabel,
                hintText: l10n.appealStatementHint,
                alignLabelWithHint: true,
              ),
            ),
            if (_error != null)
              Padding(
                padding: const EdgeInsetsDirectional.only(bottom: Space.x8),
                child: Text(_error!, style: TextStyle(color: colors.danger)),
              ),
            FilledButton(
              onPressed: _sending || !_current ? null : _submit,
              style: FilledButton.styleFrom(
                minimumSize: const Size.fromHeight(48),
              ),
              child: _sending
                  ? const SizedBox(
                      width: 18,
                      height: 18,
                      child: CircularProgressIndicator(
                        strokeWidth: 2,
                        color: Colors.white,
                      ),
                    )
                  : Text(l10n.appealSubmit),
            ),
          ],
        ),
      ),
    );
  }
}

/// A day in the reader's locale — "12 Oct 2026" or "12 अक्तू॰ 2026".
String formatDay(BuildContext context, DateTime when) => DateFormat.yMMMd(
  Localizations.localeOf(context).toLanguageTag(),
).format(when.toLocal());

String appealReasonLabel(L10n l10n, String reason) => switch (reason) {
  'MISTAKE' => l10n.appealReasonMistake,
  'CONTEXT' => l10n.appealReasonContext,
  'TOO_SEVERE' => l10n.appealReasonTooSevere,
  'ACCOUNT_COMPROMISED' => l10n.appealReasonCompromised,
  _ => l10n.appealReasonOther,
};

String appealStatusLabel(L10n l10n, Appeal appeal) {
  if (!appeal.isDecided) {
    return appeal.status == 'IN_REVIEW'
        ? l10n.appealStatusInReview
        : l10n.appealStatusReceived;
  }
  return switch (appeal.outcome) {
    'OVERTURNED' => l10n.appealOutcomeOverturned,
    'MODIFIED' => l10n.appealOutcomeModified,
    'INVALID' => l10n.appealOutcomeInvalid,
    _ => l10n.appealOutcomeUpheld,
  };
}

/// What a restricted capability means for the person, in their language.
String capabilityLabel(L10n l10n, String capability) => switch (capability) {
  'POST_CREATE' => l10n.capabilityPost,
  'COMMENT_CREATE' => l10n.capabilityComment,
  'MESSAGE_SEND' => l10n.capabilityMessage,
  'REACTION_CREATE' => l10n.capabilityReact,
  'FOLLOW_CREATE' => l10n.capabilityFollow,
  'MEDIA_UPLOAD' => l10n.capabilityMedia,
  _ => l10n.capabilityOther(capability.toLowerCase().replaceAll('_', ' ')),
};
