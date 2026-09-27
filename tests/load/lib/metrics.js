// Custom metrics shared by every scenario.
//
// Declared in one module that every script imports, so a threshold on any of them always refers to a
// registered metric, whichever subset of scenarios a run selects.
import { Counter, Rate, Trend } from 'k6/metrics';

// HTTP
export const rateLimited = new Counter('nexora_rate_limited'); // 429s, tagged by request name
export const authRejected = new Counter('nexora_auth_rejected'); // 401s: expired / revoked tokens
export const tokenRefreshes = new Counter('nexora_token_refreshes');
export const tokenRefreshFailed = new Counter('nexora_token_refresh_failed');

// Realtime gateway
export const wsAuthOk = new Rate('nexora_ws_auth_ok'); // AUTH answered by READY in time
export const wsAuthReady = new Trend('nexora_ws_auth_ready', true); // socket open -> READY
export const wsSubOk = new Rate('nexora_ws_sub_ok'); // SUB answered by SUBBED
export const wsPongRtt = new Trend('nexora_ws_pong_rtt', true); // PING -> PONG
export const wsPongOk = new Rate('nexora_ws_pong_ok');
export const wsMsgEcho = new Trend('nexora_ws_msg_echo', true); // MSG_SEND -> own MSG (by clientId)
export const wsMsgEchoOk = new Rate('nexora_ws_msg_echo_ok');
export const wsSessionOk = new Rate('nexora_ws_session_ok'); // held to the end, closed by us
export const wsUnexpectedClose = new Counter('nexora_ws_unexpected_close');
export const wsErrorFrames = new Counter('nexora_ws_error_frames'); // ERROR frames, tagged by code
export const wsFramesReceived = new Counter('nexora_ws_frames_received');
