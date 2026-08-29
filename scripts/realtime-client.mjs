#!/usr/bin/env node
/**
 * A scriptable WebSocket client, so scripts/smoke-realtime.sh can assert on real frames.
 *
 * Why this exists
 * ---------------
 * Every other suite in scripts/ is curl plus python3, and neither speaks WebSocket. The options were a
 * new system dependency (websocat, wscat) that CI and every contributor's laptop would have to install,
 * or Node — which is already required for the whole workspace and is pinned by .nvmrc. Node 22 has a
 * global WebSocket, so this needs no package either.
 *
 * It deliberately sends no Origin header. A Node client is not a browser, and Spring's origin check
 * permits a request without one — which is correct and worth stating, because it means the origin
 * allow-list in RealtimeConfiguration is not what protects this endpoint. The AUTH frame is.
 *
 * Protocol
 * --------
 * Reads a JSON program on stdin and writes one JSON result to stdout:
 *
 *   { "url": "ws://localhost:8081/ws",
 *     "steps": [
 *       { "send": { "t": "AUTH", "token": "..." } },
 *       { "await": "READY", "timeoutMs": 5000 },
 *       { "sleep": 250 },
 *       { "awaitClose": true, "timeoutMs": 8000 }
 *     ],
 *     "drainMs": 300 }
 *
 *   { "ok": true, "frames": [ ... ], "close": { "code": 4401, "reason": "..." }, "steps": [ ... ] }
 *
 * `await` resolves on the FIRST frame whose `t` matches, including one already received — which matters,
 * because a frame can arrive before the step that waits for it. A driver that only looked at frames
 * arriving after the wait began would be a race that fails a few percent of the time, and an
 * intermittently red suite gets ignored.
 *
 * `await` also takes an optional `where`, and it is not a convenience. A conversation channel can carry
 * more than one message in the window a test is watching — the gateway writes its outbox row in its own
 * process while the api drains it up to a second later, so "the next MSG" and "the MSG I just sent" are
 * genuinely different frames in a nondeterministic order. Without a predicate, an assertion about a
 * specific message passes or fails depending on which arrived first. `where` matches fields at the top
 * level of the frame or inside its `d` payload, so a caller does not have to know which holds what:
 *
 *   { "await": "MSG", "where": { "body": "hello" }, "timeoutMs": 20000 }
 *
 * Exit code is 0 when every step succeeded and 1 otherwise, so the shell can branch without parsing.
 * The result is printed either way: a failure is much easier to diagnose with the frames that did arrive.
 */

const MAX_FRAMES = 500;

function readStdin() {
  return new Promise((resolve, reject) => {
    let buffer = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      buffer += chunk;
    });
    process.stdin.on('end', () => resolve(buffer));
    process.stdin.on('error', reject);
  });
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Whether a frame satisfies every entry in a `where` predicate.
 *
 * Looks for each field at the top level and then inside `d`, because the envelope splits fields between
 * the two — `clientId` is inside the message projection, `ch` is not — and a test should not have to
 * track which. Compared as strings so a caller can write a number or a boolean in JSON without the
 * comparison depending on the type the server chose.
 */
function matches(frame, where) {
  return Object.entries(where).every(([field, expected]) => {
    const payload = frame.d && typeof frame.d === 'object' ? frame.d : {};
    const actual = field in payload ? payload[field] : frame[field];
    return String(actual) === String(expected);
  });
}

async function main() {
  const program = JSON.parse(await readStdin());
  const url = program.url ?? 'ws://localhost:8081/ws';
  const steps = program.steps ?? [];
  const drainMs = program.drainMs ?? 200;

  /** Every frame received, in order, with the offset at which it arrived. */
  const frames = [];
  const stepResults = [];
  let close = null;
  let openError = null;

  const socket = new WebSocket(url);
  socket.binaryType = 'arraybuffer';

  const start = Date.now();
  let notify = () => { };
  const changed = () => {
    const previous = notify;
    notify = () => { };
    previous();
  };

  socket.addEventListener('message', (event) => {
    let parsed;
    try {
      parsed = JSON.parse(typeof event.data === 'string' ? event.data : '');
    } catch {
      parsed = { t: '__unparseable', raw: String(event.data).slice(0, 200) };
    }
    if (frames.length < MAX_FRAMES) {
      frames.push({ ...parsed, atMs: Date.now() - start });
    }
    changed();
  });

  socket.addEventListener('close', (event) => {
    close = { code: event.code, reason: event.reason };
    changed();
  });

  socket.addEventListener('error', () => {
    // The close event carries the useful detail; an error on its own says only "it failed".
    openError = openError ?? 'socket error';
    changed();
  });

  const opened = await new Promise((resolve) => {
    if (socket.readyState === WebSocket.OPEN) {
      resolve(true);
      return;
    }
    const timer = setTimeout(() => resolve(false), 10_000);
    socket.addEventListener('open', () => {
      clearTimeout(timer);
      resolve(true);
    });
    socket.addEventListener('close', () => {
      clearTimeout(timer);
      resolve(false);
    });
  });

  if (!opened) {
    console.log(JSON.stringify({
      ok: false,
      error: 'could not open the socket',
      close,
      frames,
      steps: stepResults,
    }));
    process.exit(1);
  }

  /** Waits until `test` is satisfied by the state built up so far, or times out. */
  async function until(test, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    for (; ;) {
      const found = test();
      if (found !== undefined && found !== null && found !== false) {
        return found;
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        return null;
      }
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, Math.min(remaining, 50));
        notify = () => {
          clearTimeout(timer);
          resolve();
        };
      });
    }
  }

  let ok = true;
  let consumed = 0;

  for (const step of steps) {
    if (step.send !== undefined) {
      if (socket.readyState !== WebSocket.OPEN) {
        stepResults.push({ step: 'send', ok: false, why: 'socket is not open' });
        ok = false;
        break;
      }
      socket.send(typeof step.send === 'string' ? step.send : JSON.stringify(step.send));
      stepResults.push({ step: 'send', t: step.send?.t ?? 'raw', ok: true });
      continue;
    }

    if (step.sleep !== undefined) {
      await delay(step.sleep);
      stepResults.push({ step: 'sleep', ms: step.sleep, ok: true });
      continue;
    }

    if (step.await !== undefined) {
      const wanted = step.await;
      const where = step.where ?? null;
      // Searches from `consumed`, so two consecutive awaits for the same type match two frames rather
      // than the same one twice.
      const found = await until(() => {
        for (let i = consumed; i < frames.length; i += 1) {
          if (frames[i].t !== wanted) {
            continue;
          }
          if (where && !matches(frames[i], where)) {
            // Deliberately does NOT advance `consumed`: a non-matching frame of the right type is not
            // this step's frame, and skipping past it would hide it from a later await.
            continue;
          }
          consumed = i + 1;
          return frames[i];
        }
        return null;
      }, step.timeoutMs ?? 5000);

      stepResults.push({
        step: 'await',
        t: wanted,
        where,
        ok: Boolean(found),
        frame: found ?? null,
      });
      if (!found) {
        ok = false;
        break;
      }
      continue;
    }

    if (step.awaitClose !== undefined) {
      const found = await until(() => close, step.timeoutMs ?? 8000);
      stepResults.push({ step: 'awaitClose', ok: Boolean(found), close: found ?? null });
      if (!found) {
        ok = false;
        break;
      }
      continue;
    }

    stepResults.push({ step: 'unknown', ok: false, raw: step });
    ok = false;
    break;
  }

  // A short drain, so a frame the server sent just after the last step is still reported. Without it a
  // fan-out assertion has to be the final step of every program.
  if (drainMs > 0 && close === null) {
    await delay(drainMs);
  }

  try {
    if (socket.readyState === WebSocket.OPEN) {
      socket.close(1000, 'done');
    }
  } catch {
    // Already closing.
  }

  console.log(JSON.stringify({ ok, frames, close, steps: stepResults, error: openError }));
  process.exit(ok ? 0 : 1);
}

main().catch((error) => {
  console.log(JSON.stringify({ ok: false, error: String(error && error.stack ? error.stack : error) }));
  process.exit(1);
});
