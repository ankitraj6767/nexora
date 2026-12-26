import 'dart:async';

import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/cursor_page.dart';
import '../../models/event.dart';
import '../../services/services.dart';
import '../../services/session_controller.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/l10n_format.dart';
import '../../widgets/avatar.dart';
import '../../widgets/states.dart';

/// The full attendee roster of an event: filterable by answer, paged by cursor. Host and co-hosts only.
///
/// `GET /events/{id}/attendees` is 404 to anybody else who can see the event, so a non-manager who reaches this
/// screen by a stale link sees the ordinary error state rather than an empty list that implies nobody answered.
/// A filter change starts from the top, because the server binds each cursor to the filter it was issued for.
class EventAttendeesScreen extends StatefulWidget {
  const EventAttendeesScreen({super.key, required this.eventId});

  final String eventId;

  @override
  State<EventAttendeesScreen> createState() => _EventAttendeesScreenState();
}

class _EventAttendeesScreenState extends State<EventAttendeesScreen> {
  String? _status;
  CursorPage<EventAttendee>? _page;
  Object? _error,_pageError;
  bool _loading=true,_loadingMore=false;
  int _generation=0;
  final _seenCursors=<String>{};
  late final Services _services;
  String? _owner;
  late String _target;
  late int _epoch,_session;
  StreamSubscription<void>? _credentials;

  String? get _actor=>_services.api.hasSession && _services.session.isValidated &&
      _services.session.status==AuthStatus.signedIn ? _services.session.profileCacheOwner : null;
  bool get _ownsScope=>mounted && _owner!=null && _owner==_actor &&
      _epoch==_services.api.credentialEpoch && _session==_services.api.sessionGeneration &&
      _target==widget.eventId;
  bool _current(int generation,String target,String? filter)=>_ownsScope &&
      _generation==generation && _target==target && _status==filter;

  @override
  void initState() {
    super.initState();
    _services=NexoraScope.of(context);
    _owner=_actor;
    _epoch=_services.api.credentialEpoch;
    _session=_services.api.sessionGeneration;
    _target=widget.eventId;
    _services.session.addListener(_sync);
    _credentials=_services.api.credentialEpochChanges.listen((_)=>_sync());
    _load();
  }

  @override
  void didUpdateWidget(EventAttendeesScreen oldWidget) {
    super.didUpdateWidget(oldWidget);
    if(oldWidget.eventId!=widget.eventId) _sync();
  }

  void _sync() {
    if(!mounted) return;
    final owner=_actor,epoch=_services.api.credentialEpoch,session=_services.api.sessionGeneration,target=widget.eventId;
    if(owner==_owner && epoch==_epoch && session==_session && target==_target) return;
    _generation++;
    setState(() {
      _owner=owner;_epoch=epoch;_session=session;_target=target;
      _status=null;_page=null;_error=null;_pageError=null;
      _loading=false;_loadingMore=false;_seenCursors.clear();
    });
    if(owner!=null) _load();
  }

  @override
  void dispose() {
    _services.session.removeListener(_sync);
    _credentials?.cancel();
    super.dispose();
  }

  Future<void> _load() async {
    if(!_ownsScope) return;
    final generation=++_generation,target=_target,filter=_status;
    setState(() {
      _loading=true;_loadingMore=false;_error=null;_pageError=null;_page=null;
      _seenCursors.clear();
    });
    try {
      final page=await _services.events.rosterExact(target,status:filter);
      if(!_current(generation,target,filter)) return;
      setState(() {
        _page=page;
        if(page.nextCursor!=null) _seenCursors.add(page.nextCursor!);
        _loading=false;
      });
    } catch(error) {
      if(!_current(generation,target,filter)) return;
      setState(() { _error=error;_loading=false; });
    }
  }

  Future<void> _loadMore({bool explicit=false}) async {
    final page=_page;
    if(!_ownsScope || page==null || !page.hasMore || _loadingMore || _loading ||
        (_pageError!=null && !explicit)) {
      return;
    }
    final generation=_generation,target=_target,filter=_status;
    setState(() { _loadingMore=true;_pageError=null; });
    try {
      final next=await _services.events.rosterExact(target,status:filter,cursor:page.nextCursor);
      if(!_current(generation,target,filter) || !identical(page,_page)) return;
      if(next.nextCursor!=null && _seenCursors.contains(next.nextCursor)) {
        throw const FormatException('Roster continuation repeated');
      }
      final ids=page.items.map((item)=>item.userId).toSet();
      setState(() {
        _page=CursorPage(items:[...page.items,...next.items.where((row)=>ids.add(row.userId))],
            nextCursor:next.nextCursor,totalCount:next.totalCount);
        if(next.nextCursor!=null) _seenCursors.add(next.nextCursor!);
        _loadingMore=false;
      });
    } catch(error) {
      if(!_current(generation,target,filter)) return;
      setState(() { _loadingMore=false;_pageError=error; });
    }
  }

  void _filter(String? status) {
    if(!_ownsScope || status==_status) return;
    setState(()=>_status=status);
    _load();
  }

  Widget _continuation(L10n l10n) {
    if(_loadingMore || _pageError!=null) {
      return PaginationFooter(isLoading:_loadingMore,error:_pageError,
          onRetry:()=>_loadMore(explicit:true),hasMore:true);
    }
    return Center(child:TextButton(onPressed:()=>_loadMore(explicit:true),child:Text(l10n.ownListLoadMore)));
  }

  String _answer(L10n l10n, String rsvp) => switch (rsvp) {
        'GOING' => l10n.eventsGoing,
        'INTERESTED' => l10n.eventsInterested,
        _ => l10n.eventsNotGoing,
      };

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final page = _page;
    final generation=_generation,target=_target,filter=_status;
    bool current()=>_current(generation,target,filter);

    final filters = <(String?, String)>[
      (null, l10n.eventAttendeesEveryone),
      ('GOING', l10n.eventsGoing),
      ('INTERESTED', l10n.eventsInterested),
      ('NOT_GOING', l10n.eventsNotGoing),
    ];

    Widget body;
    if (!_ownsScope) {
      body=EmptyStateView(title:l10n.eventDetailUnavailableTitle,message:l10n.eventDetailUnavailableBody,icon:Icons.groups_outlined);
    } else if (_loading) {
      body = const LoadingState();
    } else if (_error != null) {
      body = ErrorStateView(error: _error!, onRetry: _load);
    } else if (page == null || (page.isEmpty && !page.hasMore)) {
      body = EmptyStateView(
        title: l10n.eventAttendeesEmptyTitle,
        message: l10n.eventAttendeesEmptyBody,
        icon: Icons.groups_outlined,
      );
    } else {
      body = RefreshIndicator(
        onRefresh: _load,
        child: NotificationListener<ScrollNotification>(
          onNotification: (notification) {
            if (current() && notification.metrics.extentAfter < 400) _loadMore();
            return false;
          },
          child: ListView.separated(
            physics:const AlwaysScrollableScrollPhysics(),
            itemCount: page.items.length + (page.hasMore ? 1 : 0),
            separatorBuilder: (_, _) => Divider(height: 1, color: colors.border),
            itemBuilder: (context, index) {
              if(!current()) return const SizedBox.shrink();
              if(index>=page.items.length) return _continuation(l10n);
              final attendee = page.items[index];
              return ListTile(
                onTap: attendee.handle == null ? null : () { if(current()) context.push('/u/${attendee.handle}'); },
                leading: Avatar(label: attendee.title, seed: attendee.userId),
                title: Text(attendee.title, maxLines: 1, overflow: TextOverflow.ellipsis),
                subtitle: Text(
                  [
                    if (attendee.handle != null) '@${attendee.handle}',
                    if (attendee.respondedAt != null) relativeTimeOf(context, attendee.respondedAt),
                    if (attendee.invited) l10n.eventAttendeesInvited,
                  ].join(' · '),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(color: colors.textMuted, fontSize: 12),
                ),
                trailing: Text(_answer(l10n, attendee.rsvp),
                    style: TextStyle(color: colors.textMuted, fontSize: 12)),
              );
            },
          ),
        ),
      );
    }

    return Scaffold(
      appBar: AppBar(
        title: Text(l10n.eventAttendeesTitle),
        bottom: PreferredSize(
          preferredSize: const Size.fromHeight(52),
          child: SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            padding: const EdgeInsets.symmetric(horizontal: Space.x12, vertical: Space.x8),
            child: Row(
              children: [
                for (final filter in filters) ...[
                  ChoiceChip(
                    label: Text(filter.$2),
                    selected: _status == filter.$1,
                    onSelected: !_ownsScope ? null : (_) => _filter(filter.$1),
                  ),
                  const SizedBox(width: Space.x8),
                ],
              ],
            ),
          ),
        ),
      ),
      body: body,
    );
  }
}
