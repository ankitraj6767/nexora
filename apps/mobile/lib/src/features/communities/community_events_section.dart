import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/community.dart';
import '../../models/event.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';

/// A community's upcoming events (`GET /communities/{id}/events`), with tap-through to each event and a
/// **Create event** action for members.
///
/// Loaded and failing on its own, like the web page's events section: a dropped read here says so with a
/// retry, and never takes the community's posts down with it. The create action mirrors the web's
/// `/events/new?community=<id>` and is offered to members only, because the server refuses a community event
/// from a non-member or a banned account.
class CommunityEventsSection extends StatefulWidget {
  const CommunityEventsSection({
    super.key,
    required this.community,
    this.scopeCurrent,
    this.onAccessDenied,
  });

  final Community community;
  final bool Function()? scopeCurrent;
  final bool Function(Object)? onAccessDenied;

  @override
  State<CommunityEventsSection> createState() => _CommunityEventsSectionState();
}

class _CommunityEventsSectionState extends State<CommunityEventsSection> {
  List<Event> _events = const [];
  Object? _error;
  bool _loading = true;
  int _sequence = 0;
  bool get _current => mounted && (widget.scopeCurrent?.call() ?? true);

  /// How many to show inline. The endpoint answers upcoming events only, so this is a short list anyway.
  static const _inline = 5;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (_current) _load();
    });
  }

  @override
  void didUpdateWidget(CommunityEventsSection oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.community.id != widget.community.id) _load();
  }

  Future<void> _load() async {
    if (!_current) return;
    final sequence = ++_sequence, id = widget.community.id;
    bool current() =>
        _current && sequence == _sequence && id == widget.community.id;
    setState(() {
      _loading = true;
      _error = null;
      _events = const [];
    });
    try {
      final events = await NexoraScope.of(context).communities.eventsExact(id);
      if (!current()) return;
      setState(() {
        _events = events;
        _loading = false;
      });
    } catch (error) {
      if (!current()) return;
      if (widget.onAccessDenied?.call(error) == true) return;
      setState(() {
        _error = error;
        _loading = false;
      });
    }
  }

  Future<void> _create() async {
    if (!_current) return;
    final community = widget.community;
    await context.push(
      '/events/new?community=${Uri.encodeQueryComponent(community.id)}',
      extra: <String, dynamic>{'communityName': community.name},
    );
    if (_current) await _load();
  }

  bool get _canCreate =>
      _current &&
      widget.community.isMember &&
      !widget.community.viewerBanned &&
      widget.community.canRead;

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final locale = Localizations.localeOf(context).toLanguageTag();
    if (!_current) return const SizedBox.shrink();
    return Padding(
      key: const Key('community-events'),
      padding: const EdgeInsets.fromLTRB(
        Space.x16,
        Space.x12,
        Space.x16,
        Space.x4,
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Expanded(
                child: Semantics(
                  header: true,
                  child: Text(
                    l10n.communityEventsTitle,
                    style: const TextStyle(
                      fontSize: 14,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                ),
              ),
              if (_canCreate)
                TextButton.icon(
                  key: const Key('community-events-create'),
                  onPressed: _create,
                  style: TextButton.styleFrom(
                    minimumSize: const Size(
                      kMinInteractiveDimension,
                      kMinInteractiveDimension,
                    ),
                  ),
                  icon: const Icon(Icons.add, size: 18),
                  label: Text(l10n.communityEventsCreate),
                ),
            ],
          ),
          if (_loading)
            const Padding(
              padding: EdgeInsets.symmetric(vertical: Space.x16),
              child: Center(
                child: SizedBox(
                  width: 20,
                  height: 20,
                  child: CircularProgressIndicator(strokeWidth: 2),
                ),
              ),
            )
          else if (_error != null)
            ListTile(
              contentPadding: EdgeInsets.zero,
              leading: Icon(Icons.cloud_off_outlined, color: colors.textMuted),
              title: Text(
                l10n.communityEventsError,
                style: const TextStyle(fontSize: 13),
              ),
              trailing: TextButton(
                onPressed: _load,
                child: Text(l10n.actionRetry),
              ),
            )
          else if (_events.isEmpty)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: Space.x8),
              child: Text(
                l10n.communityEventsBoundedEmpty,
                style: TextStyle(
                  color: colors.textMuted,
                  fontSize: 13,
                  height: 1.4,
                ),
              ),
            )
          else
            for (final event in _events.take(_inline))
              ListTile(
                key: ValueKey('community-event-${event.id}'),
                contentPadding: EdgeInsets.zero,
                minTileHeight: kMinInteractiveDimension,
                onTap: () {
                  if (_current) context.push('/e/${event.id}');
                },
                leading: Icon(
                  event.online ? Icons.videocam_outlined : Icons.event_outlined,
                  color: colors.textMuted,
                ),
                title: Text(
                  event.title,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(
                    fontSize: 14,
                    fontWeight: FontWeight.w500,
                  ),
                ),
                subtitle: Text(
                  [
                    DateFormat.yMMMd(
                      locale,
                    ).add_jm().format(event.startsAt.toLocal()),
                    if (event.online)
                      l10n.eventCreateOnline
                    else if (event.locationName != null &&
                        event.locationName!.isNotEmpty)
                      event.locationName!,
                  ].join(' · '),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(color: colors.textMuted, fontSize: 12),
                ),
                trailing: const Icon(Icons.chevron_right),
              ),
        ],
      ),
    );
  }
}
