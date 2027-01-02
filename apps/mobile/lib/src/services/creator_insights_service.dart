import '../core/api_client.dart';
import '../models/creator_insights.dart';

/// Only the current caller's aggregate series. No user or page identifier
/// is accepted, and no receipt is cached or adapted from another endpoint.
class CreatorInsightsService {
  CreatorInsightsService(this._api);
  final NexoraApiClient _api;

  Future<CreatorFollowerSeries> followers(CreatorInsightsPeriod period) async =>
      CreatorFollowerSeries.checked(
        await _read('/api/v1/creators/me/followers/series', period),
        period,
      );

  Future<CreatorEngagementSeries> engagement(
    CreatorInsightsPeriod period,
  ) async => CreatorEngagementSeries.checked(
    await _read('/api/v1/creators/me/engagement/series', period),
    period,
  );

  Future<Object?> _read(String path, CreatorInsightsPeriod period) async {
    final epoch = _api.credentialEpoch, session = _api.sessionGeneration;
    if (!_api.hasSession) {
      throw const FormatException('Insights scope unavailable');
    }
    var whole = false;
    final payload = await _api.readExactSession(
      '$path?days=${period.days}',
      fresh: true,
      onHeaders: (headers) {
        final type = headers['content-type'];
        whole =
            type != null &&
            !type.contains(',') &&
            type.split(';').first.trim().toLowerCase() == 'application/json' &&
            !headers.containsKey('content-range') &&
            !headers.containsKey('x-next-cursor');
      },
    );
    if (!whole ||
        !_api.hasSession ||
        epoch != _api.credentialEpoch ||
        session != _api.sessionGeneration) {
      throw const FormatException('Unconfirmed current insights receipt');
    }
    return payload;
  }
}
