import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:nexora_mobile/src/core/api_client.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/services/media_service.dart';

import 'support/fake_storage.dart';

const tickets='/api/v1/media/tickets';
const complete='/api/v1/media/asset/complete';
const read='/api/v1/media/asset';
const gif='/api/v1/media/gifs/import';
const storage='/asset';

http.Response json(Object value,[int status=200]) => http.Response(jsonEncode(value),status,
    headers:{'content-type':'application/json'});
Map<String,Object?> ticket() => {'assetId':'asset','url':'https://storage.test/asset','method':'PUT','headers':{}};
Map<String,Object?> asset({String id='asset',String status='PROCESSING',String kind='IMAGE'}) =>
    {'id':id,'kind':kind,'status':status,'renditions':<Object>[]};

Future<({NexoraApiClient api, MediaService media, List<http.Request> calls})> harness(
    Future<http.Response> Function(http.Request) handler) async {
  final calls=<http.Request>[];
  final api=NexoraApiClient(tokenStore:TokenStore(inMemorySecureStorage({})),httpClient:MockClient((r) {
    calls.add(r);
    return handler(r);
  }));
  await api.setTokens(const TokenPair(accessToken:'old',refreshToken:'old-r'));
  return (api:api,media:MediaService(api),calls:calls);
}

Future<void> replace(NexoraApiClient api) =>
    api.setTokens(const TokenPair(accessToken:'new',refreshToken:'new-r'));

void main() {
  final bytes=Uint8List.fromList([1,2,3,4]);

  test('unsubscribed old upload stream cannot create a ticket for replacement actor', () async {
    final h=await harness((_) async => json(ticket(),201));
    final old=h.media.upload(bytes:bytes,contentType:'image/png');
    await replace(h.api);
    expect((await old.toList()).single.phase,UploadPhase.cancelled);
    expect(h.calls,isEmpty);
  });

  test('held old ticket retires without uploading bytes or finalizing', () async {
    final started=Completer<void>(), release=Completer<void>();
    final h=await harness((r) async {
      started.complete();
      await release.future;
      return json(ticket(),201);
    });
    final pending=h.media.upload(bytes:bytes,contentType:'image/png').toList();
    await started.future;
    await replace(h.api);
    release.complete();
    final events=await pending;
    expect(events.last.phase,UploadPhase.cancelled);
    expect(events.last.assetId,isNull);
    expect(h.calls.map((r)=>r.url.path),[tickets]);
  });

  test('old signed storage upload already in flight cannot complete under replacement credentials', () async {
    final started=Completer<void>(), release=Completer<void>();
    final h=await harness((r) async {
      if(r.url.path==tickets) return json(ticket(),201);
      if(r.url.path==storage) {
        expect(r.headers.containsKey('Authorization'),isFalse);
        started.complete();
        await release.future;
        return http.Response('',200);
      }
      return json(asset());
    });
    final pending=h.media.upload(bytes:bytes,contentType:'image/png',altText:'old private alt text').toList();
    await started.future;
    await replace(h.api);
    release.complete();
    final events=await pending;
    expect(events.last.phase,UploadPhase.cancelled);
    expect(h.calls.map((r)=>r.url.path),[tickets,storage]);
  });

  test('processing poll cannot fetch prior asset under replacement credentials; old GIF import cannot poll either', () async {
    final h=await harness((r) async {
      if(r.url.path==tickets) return json(ticket(),201);
      if(r.url.path==storage) return http.Response('',200);
      return json(asset());
    });
    final events=<UploadProgress>[];
    final processing=Completer<void>(), done=Completer<void>();
    final subscription=h.media.upload(bytes:bytes,contentType:'image/png').listen((event) {
      events.add(event);
      if(event.phase==UploadPhase.processing && !processing.isCompleted) processing.complete();
    },onDone:done.complete);
    await processing.future;
    await replace(h.api);
    await done.future;
    await subscription.cancel();
    expect(events.last.phase,UploadPhase.cancelled);
    expect(h.calls.map((r)=>r.url.path),[tickets,storage,complete]);

    final started=Completer<void>(), release=Completer<void>();
    final imported=await harness((r) async {
      expect(r.url.path,gif);
      started.complete();
      await release.future;
      return json(asset(kind:'GIF'));
    });
    final pending=imported.media.importGif('synthetic-provider-id').toList();
    await started.future;
    await replace(imported.api);
    release.complete();
    expect((await pending).last.phase,UploadPhase.cancelled);
    expect(imported.calls.map((r)=>r.url.path),[gif]);
  });

  test('mismatched or unconfirmed completion cannot emit attachable processing/ready', () async {
    for (final result in [asset(id:'wrong'),asset(status:'PENDING')]) {
      final h=await harness((r) async {
        if(r.url.path==tickets) return json(ticket(),201);
        if(r.url.path==storage) return http.Response('',200);
        return json(result);
      });
      final events=await h.media.upload(bytes:bytes,contentType:'image/png').toList();
      expect(events.last.phase,UploadPhase.failed);
      expect(events.any((p)=>p.phase==UploadPhase.processing || p.phase==UploadPhase.ready),isFalse);
      expect(h.calls.map((r)=>r.url.path),[tickets,storage,complete]);
    }
  });
}
