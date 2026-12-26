import 'dart:async';

import 'package:flutter/material.dart';

import '../../core/api_exception.dart';
import '../../services/session_controller.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../models/page_profile.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/format.dart';
import '../../widgets/states.dart';

/// Current authorized page insights. The server counts surviving follows only, not net growth.
class PageInsightsScreen extends StatefulWidget {
  const PageInsightsScreen({super.key,required this.pageId});
  final String pageId;
  @override
  State<PageInsightsScreen> createState()=>_PageInsightsScreenState();
}

class _PageInsightsScreenState extends State<PageInsightsScreen> {
  late final Services _services;
  late String _target;
  String? _owner;
  late int _epoch,_session;
  int _generation=0;
  bool _visible=true,_deferred=false,_loading=true,_denied=false;
  PageInsights? _insights;
  Object? _error;
  StreamSubscription<void>? _credentials;

  String? get _actor=>_services.api.hasSession && _services.session.isValidated &&
      _services.session.status==AuthStatus.signedIn ? _services.session.profileCacheOwner:null;
  bool get _ownsScope=>mounted && _owner!=null && _owner==_actor &&
      _epoch==_services.api.credentialEpoch && _session==_services.api.sessionGeneration && _target==widget.pageId;
  bool _current(int generation,String target)=>_ownsScope && generation==_generation && target==_target;

  @override
  void initState() {
    super.initState();
    _services=NexoraScope.of(context);
    _owner=_actor;_target=widget.pageId;
    _epoch=_services.api.credentialEpoch;_session=_services.api.sessionGeneration;
    _services.session.addListener(_sync);
    _credentials=_services.api.credentialEpochChanges.listen((_)=>_sync());
    _load();
  }
  @override
  void didUpdateWidget(PageInsightsScreen oldWidget) {
    super.didUpdateWidget(oldWidget);
    if(oldWidget.pageId!=widget.pageId) _sync();
  }
  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _visible=TickerMode.valuesOf(context).enabled && (ModalRoute.isCurrentOf(context)??true);
    if(_visible && _deferred) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if(mounted && _visible && _deferred && _ownsScope) _load();
      });
    }
  }
  void _sync() {
    if(!mounted) return;
    final actor=_actor,epoch=_services.api.credentialEpoch,session=_services.api.sessionGeneration,target=widget.pageId;
    if(actor==_owner && epoch==_epoch && session==_session && target==_target) return;
    _generation++;
    setState((){
      _owner=actor;_epoch=epoch;_session=session;_target=target;
      _insights=null;_error=null;_loading=false;_denied=false;_deferred=actor!=null && !_visible;
    });
    if(actor!=null && _visible) _load();
  }
  @override
  void dispose() {
    _services.session.removeListener(_sync);_credentials?.cancel();super.dispose();
  }

  Future<void> _load() async {
    if(!_ownsScope) {
      if(mounted) setState(()=>_loading=false);
      return;
    }
    final generation=++_generation,target=_target;
    setState((){_insights=null;_error=null;_denied=false;_loading=true;_deferred=false;});
    try {
      final page=await _services.pages.byIdExact(target);
      if(!_current(generation,target)) return;
      if(!page.canSeeInsights) {
        setState((){_denied=true;_loading=false;});return;
      }
      final insights=await _services.pages.insights(target);
      if(!_current(generation,target)) return;
      setState((){_insights=insights;_loading=false;});
    } catch(error) {
      if(!_current(generation,target)) return;
      setState((){
        _denied=error is ApiException && error.isForbidden;
        _error=_denied?null:error;_loading=false;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n=L10n.of(context),colors=context.colors,insights=_insights;
    final dates=MaterialLocalizations.of(context);
    return Scaffold(appBar:AppBar(title:Text(l10n.pagesInsights)),body:
      !_ownsScope || _denied ? EmptyStateView(title:l10n.pageInsightsDeniedTitle,
          message:l10n.pageInsightsDeniedBody,icon:Icons.lock_outline,
          action:_ownsScope?TextButton(onPressed:_load,child:Text(l10n.actionRetry)):null):
      _loading?const LoadingState():
      _error!=null?ErrorStateView(error:_error!,onRetry:_load):
      insights==null?EmptyStateView(title:l10n.pageInsightsEmptyTitle,message:l10n.pageInsightsEmptyBody,
          icon:Icons.insights_outlined):RefreshIndicator(onRefresh:_load,child:ListView(
        padding:const EdgeInsets.all(Space.x16),children:[
          Text(l10n.pageInsightsUtcWindow(dates.formatShortDate(insights.from),
              dates.formatShortDate(insights.to.subtract(const Duration(days:1)))),
              style:TextStyle(color:colors.textMuted,fontSize:13)),
          const SizedBox(height:Space.x12),
          Row(children:[
            _MetricCard(label:l10n.profileFollowers,value:compactCount(insights.followerCount)),
            const SizedBox(width:Space.x8),
            _MetricCard(label:l10n.pageInsightsSurvivingGained,value:compactCount(insights.followersGained)),
          ]),
          const SizedBox(height:Space.x16),
          NoticeBanner(message:l10n.pageInsightsSurvivingExplanation,icon:Icons.info_outline),
          const SizedBox(height:Space.x24),
          Text(l10n.pageInsightsSurvivingSeries,style:TextStyle(color:colors.textSubtle,fontSize:13,fontWeight:FontWeight.w600)),
          const SizedBox(height:Space.x12),
          _GrowthChart(points:insights.series),
          ExpansionTile(title:Text(l10n.pageInsightsDailyValues),children:[
            for(final point in insights.series) ListTile(dense:true,
                title:Text(dates.formatShortDate(point.date)),trailing:Text('${point.value}')),
          ]),
          const SizedBox(height:Space.x12),
          Text(l10n.pagesNotComputed,style:TextStyle(color:colors.textMuted,fontWeight:FontWeight.w600)),
          const SizedBox(height:Space.x8),
          for(final item in [l10n.pageInsightsOmissionUnfollows,l10n.pageInsightsOmissionPostPerformance,
            l10n.pageInsightsOmissionDemographics])
            Padding(padding:const EdgeInsets.only(bottom:Space.x4),child:Text('• $item',style:TextStyle(color:colors.textMuted))),
          const SizedBox(height:Space.x32),
        ])));
  }
}

class _MetricCard extends StatelessWidget {
  const _MetricCard({required this.label, required this.value});

  final String label;
  final String value;

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    final card = Container(
      padding: const EdgeInsets.all(Space.x16),
      decoration: BoxDecoration(
        border: Border.all(color: colors.border),
        borderRadius: BorderRadius.circular(Radii.lg),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(value, style: const TextStyle(fontSize: 22, fontWeight: FontWeight.w700)),
          const SizedBox(height: 2),
          Text(label, style: TextStyle(color: colors.textMuted, fontSize: 12)),
        ],
      ),
    );
    return Expanded(child: card);
  }
}

/// A bare bar chart.
///
/// Hand-drawn rather than pulling in a charting dependency: this is one series of small integers, and a
/// charting library would be a large dependency for a single bar row. Values are announced to a screen
/// reader, because a chart nobody can read is decoration.
class _GrowthChart extends StatelessWidget {
  const _GrowthChart({required this.points});

  final List<InsightPoint> points;

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    final visible=points;
    final max=visible.fold<int>(0,(best,point)=>point.value>best?point.value:best);
    final scale=max==0?1:max;

    return Semantics(
      excludeSemantics:true,
      label:L10n.of(context).pageInsightsSurvivingSeries,
      child: SizedBox(
        height: 96,
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.end,
          children: [
            for (final point in visible)
              Expanded(
                child: Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 1),
                  child: Column(
                    mainAxisAlignment: MainAxisAlignment.end,
                    children: [
                      Container(
                        // A floor of 2px so a zero-day is still visible as a day rather than as a gap.
                        height: (point.value / scale * 80).clamp(2, 80),
                        decoration: BoxDecoration(
                          color: point.value == 0 ? colors.border : colors.accent,
                          borderRadius: BorderRadius.circular(2),
                        ),
                      ),
                    ],
                  ),
                ),
              ),
          ],
        ),
      ),
    );
  }
}
