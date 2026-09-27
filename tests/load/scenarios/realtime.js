// Realtime gateway: connect, authenticate, subscribe, hold, receive.
//
// Protocol (docs/api/API_SPEC.md section 3, backend/realtime/.../RealtimeGateway.java):
//   -> {"t":"AUTH","token":"<jwt>"}         must arrive within NEXORA_REALTIME_AUTH_DEADLINE (5 s)
//   <- {"t":"READY","serverTime":"..."}
//   -> {"t":"SUB","ch":"user:<ownId>"}      own notification channel
//   -> {"t":"SUB","ch":"conversation:<id>"} the provisioned direct conversation (membership-gated)
//   <- {"t":"SUBBED","ch":"..."}            one per SUB
//   -> {"t":"PING"} every LOAD_WS_PING_INTERVAL s   <- {"t":"PONG"}   (also the presence heartbeat)
//   -> {"t":"MSG_SEND","ch":"conversation:<id>","clientId":"...","body":"..."}  (LOAD_WS_SEND=1)
//   <- {"t":"MSG","ch":"...","d":{..., "clientId":"..."}}   echo, matched by clientId
// Any close we did not initiate is preceded by an ERROR frame whose `code` is recorded.
//
// Gateway defences that shape a run: 5 sockets per account, 20 per client IP, 20 frames per second
// per socket, 100 subscriptions per socket. From one laptop the per-IP cap is the binding one.
import { WebSocket } from 'k6/websockets';
import { check } from 'k6';
import exec from 'k6/execution';
import { buildOptions, wsHoldSeconds } from '../lib/profiles.js';
import { commonSetup } from '../lib/setup.js';
import { config } from '../lib/config.js';
import { account, accessToken } from '../lib/accounts.js';
import {
  wsAuthOk,
  wsAuthReady,
  wsErrorFrames,
  wsFramesReceived,
  wsMsgEcho,
  wsMsgEchoOk,
  wsPongOk,
  wsPongRtt,
  wsSessionOk,
  wsSubOk,
  wsUnexpectedClose,
} from '../lib/metrics.js';

export function realtime() {
  const a = account();
  const token = accessToken();
  const holdMs = wsHoldSeconds() * 1000;
  const channels = [`user:${a.userId}`];
  if (a.conversationId) channels.push(`conversation:${a.conversationId}`);

  const openedAt = Date.now();
  let ready = false;
  let closingByUs = false;
  let lastError = null;
  const pendingSubs = new Set(channels);
  let pingSentAt = null;
  let pingTimer = null;
  let readyTimer = null;
  let holdTimer = null;
  let echo = null; // { clientId, sentAt, done }

  const ws = new WebSocket(config.wsUrl, null, { tags: { name: 'ws.gateway' } });

  function send(frame) {
    ws.send(JSON.stringify(frame));
  }

  function finish() {
    if (closingByUs) return;
    closingByUs = true;
    clearInterval(pingTimer);
    clearTimeout(readyTimer);
    clearTimeout(holdTimer);
    for (const _ of pendingSubs) wsSubOk.add(false);
    pendingSubs.clear();
    if (pingSentAt !== null) wsPongOk.add(false);
    pingSentAt = null;
    if (echo && !echo.done) wsMsgEchoOk.add(false);
    ws.close();
  }

  ws.onopen = () => {
    send({ t: 'AUTH', token });
    // The gateway closes an unauthenticated socket at its own deadline; this fires just before it so a
    // slow READY is recorded as a failed auth rather than as an unexplained close.
    readyTimer = setTimeout(() => {
      if (!ready) {
        wsAuthOk.add(false);
        finish();
      }
    }, config.wsReadyTimeoutMs);
  };

  ws.onmessage = (event) => {
    if (closingByUs) return; // already scored; a late READY or echo must not be counted twice
    let frame;
    try {
      frame = JSON.parse(event.data);
    } catch (_) {
      wsFramesReceived.add(1, { t: 'unparseable' });
      return;
    }
    wsFramesReceived.add(1, { t: frame.t || 'unknown' });

    switch (frame.t) {
      case 'READY':
        if (ready) return;
        ready = true;
        clearTimeout(readyTimer);
        wsAuthOk.add(true);
        wsAuthReady.add(Date.now() - openedAt);
        for (const ch of channels) send({ t: 'SUB', ch });
        pingTimer = setInterval(() => {
          if (pingSentAt !== null) wsPongOk.add(false); // previous PING never answered
          pingSentAt = Date.now();
          send({ t: 'PING' });
        }, config.wsPingSeconds * 1000);
        holdTimer = setTimeout(finish, holdMs);
        break;
      case 'SUBBED':
        if (pendingSubs.delete(frame.ch)) {
          wsSubOk.add(true);
          if (frame.ch.startsWith('conversation:') && config.wsSendMessage && !echo) {
            echo = {
              clientId: `k6ws-${exec.vu.idInTest}-${exec.vu.iterationInScenario}-${Date.now()}`,
              sentAt: Date.now(),
              done: false,
            };
            send({
              t: 'MSG_SEND',
              ch: frame.ch,
              clientId: echo.clientId,
              body: 'k6 realtime probe',
            });
          }
        }
        break;
      case 'PONG':
        if (pingSentAt !== null) {
          wsPongRtt.add(Date.now() - pingSentAt);
          wsPongOk.add(true);
          pingSentAt = null;
        }
        break;
      case 'PING':
        // Server-initiated liveness write (RealtimeMaintenance). Not answered: PONG is not an inbound
        // frame type, and the gateway closes 4400 UNKNOWN_FRAME_TYPE on it. Presence is refreshed by
        // our own PING instead.
        break;
      case 'MSG': {
        const d = frame.d || {};
        if (
          echo &&
          !echo.done &&
          (d.clientId === echo.clientId || frame.clientId === echo.clientId)
        ) {
          echo.done = true;
          wsMsgEcho.add(Date.now() - echo.sentAt);
          wsMsgEchoOk.add(true);
        }
        break;
      }
      case 'ERROR':
        lastError = frame.code || 'UNKNOWN';
        wsErrorFrames.add(1, { code: lastError });
        if (config.debug) console.warn(`ws ERROR ${frame.code}: ${frame.message}`);
        // A refused send is a domain error with the socket left open; count it against the echo.
        if (echo && !echo.done && ready) {
          echo.done = true;
          wsMsgEchoOk.add(false);
        }
        break;
      default:
        break;
    }
  };

  ws.onerror = (e) => {
    if (config.debug) console.warn(`ws error: ${e.error}`);
  };

  ws.onclose = (e) => {
    clearInterval(pingTimer);
    clearTimeout(readyTimer);
    clearTimeout(holdTimer);
    if (!ready && !closingByUs) wsAuthOk.add(false);
    const clean = closingByUs && ready;
    wsSessionOk.add(clean);
    if (!closingByUs) {
      wsUnexpectedClose.add(1, { code: String(e.code), error: lastError || 'none' });
      for (const _ of pendingSubs) wsSubOk.add(false);
      if (echo && !echo.done) wsMsgEchoOk.add(false);
    }
    check(null, {
      'ws session authenticated': () => ready,
      'ws session held and closed by client': () => clean,
    });
    if (!closingByUs) {
      // Reconnect with backoff, as the real clients do after a close they did not ask for. Without it a
      // dead token turns one VU into a tight reconnect loop that measures nothing but the refusal path.
      // A pending timer keeps the iteration alive, so this delays the next connect.
      setTimeout(() => {}, 2000 + Math.random() * 3000);
    }
  };
}

export const options = buildOptions(['realtime']);
export const setup = commonSetup;
export default realtime;
