import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  mkdtemp,
  mkdir,
  readFile,
  copyFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const marker = "never-print-fixture-content";
const shape = {
  components: { schemas: { [marker]: { required: ["alpha", "beta"] } } },
  paths: { "/fixture": { get: { summary: marker } } },
  servers: [{ url: "http://localhost:8080" }],
};
const canonical = (value) => JSON.stringify(value, null, 2) + "\n";

async function runSync(committed, observed, check = true) {
  const d = await mkdtemp(join(tmpdir(), "nexora-contract-check-"));
  const server = createServer((req, res) => {
    if (req.method !== "GET" || req.url !== "/api/v1/openapi.json") {
      res.writeHead(404).end();
      return;
    }
    res
      .writeHead(200, { "Content-Type": "application/json" })
      .end(JSON.stringify(observed));
  });
  try {
    await mkdir(join(d, "scripts"));
    const script = join(d, "scripts", "sync-openapi.mjs");
    const document = join(d, "openapi.json");
    await copyFile(new URL("./sync-openapi.mjs", import.meta.url), script);
    await writeFile(document, committed, { mode: 0o600 });
    await new Promise((ok, no) => {
      server.once("error", no);
      server.listen(0, "127.0.0.1", ok);
    });
    let stdout = "";
    let stderr = "";
    const code = await new Promise((ok, no) => {
      const child = spawn(
        process.execPath,
        [script, ...(check ? ["--check"] : [])],
        {
          env: { NEXORA_API_URL: `http://127.0.0.1:${server.address().port}` },
          signal: AbortSignal.timeout(4000),
        },
      );
      child.stdout.on("data", (data) => {
        stdout += data;
      });
      child.stderr.on("data", (data) => {
        stderr += data;
      });
      child.once("error", no);
      child.once("close", ok);
    });
    assert.ok(
      !stdout.includes(marker) && !stderr.includes(marker),
      "never print fixture values",
    );
    return { code, stdout, stderr, document: await readFile(document, "utf8") };
  } finally {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
    await rm(d, { recursive: true, force: true });
  }
}

test("key order still does not cause drift or writes", async () => {
  const snapshot = canonical(shape);
  const result = await runSync(snapshot, { paths: shape.paths, ...shape });
  assert.equal(result.code, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.document, snapshot);
});

test("strict drift still refuses and reports only fixed categories/counts", async () => {
  const snapshot = canonical(shape);
  const result = await runSync(snapshot, {
    components: { schemas: { [marker]: { required: ["beta", "alpha"] } } },
    paths: { "/fixture": { get: { summary: "revised" } }, "/another": {} },
    servers: [{ url: "http://localhost:8089" }],
  });
  assert.equal(result.code, 1);
  assert.match(
    result.stderr,
    /Contract drift paths: added=1, removed=0, changed=1, reordered arrays=0/,
  );
  assert.match(
    result.stderr,
    /Contract drift schemas: added=0, removed=0, changed=0, reordered arrays=1/,
  );
  assert.match(
    result.stderr,
    /Contract drift servers: added=0, removed=0, changed=1, reordered arrays=0/,
  );
  assert.match(result.stderr, /no longer matches the running API/);
  assert.ok(!result.stderr.includes("/fixture"));
  assert.ok(!result.stderr.includes("/another"));
  assert.equal(result.document, snapshot);
});

test("noncanonical committed bytes still fail without rewriting", async () => {
  const snapshot = JSON.stringify(shape);
  const result = await runSync(snapshot, shape);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /canonical formatting only/);
  assert.equal(result.document, snapshot);
});

test("malformed committed bytes do not hide strict failure", async () => {
  const snapshot = "{" + marker;
  const result = await runSync(snapshot, shape);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /malformed comparison input/);
  assert.equal(result.document, snapshot);
});

test("sync still writes the actual canonical document", async () => {
  const result = await runSync("{}", shape, false);
  assert.equal(result.code, 0);
  assert.equal(result.document, canonical(shape));
  assert.match(result.stdout, /1 paths, 1 schemas/);
});

test("one new path does not disclose its identifier or contents", async () => {
  const snapshot = canonical(shape);
  const addedRoute = "/api/v1/only-seen-in-fixture";
  const result = await runSync(snapshot, {
    ...shape,
    paths: { ...shape.paths, [addedRoute]: { get: { summary: marker } } },
  });
  assert.equal(result.code, 1);
  assert.match(result.stderr, /Contract sole addition scope: path item\./);
  assert.ok(!result.stderr.includes(addedRoute));
  assert.equal(result.document, snapshot);
});

test("a new method on a known path is classified without disclosing the new verb", async () => {
  const route = "/api/v1/known/{itemId}";
  const old = { ...shape, paths: { [route]: { get: { summary: marker } } } };
  const snapshot = canonical(old);
  const result = await runSync(snapshot, {
    ...old,
    paths: { [route]: { ...old.paths[route], delete: { summary: marker } } },
  });
  assert.equal(result.code, 1);
  assert.match(
    result.stderr,
    /HTTP operation on documented route \/api\/v1\/known\/\{itemId\}\./,
  );
  assert.doesNotMatch(result.stderr, /\bDELETE\b/i);
  assert.equal(result.document, snapshot);
});

test("new operation metadata names only the already documented route and verb", async () => {
  const route = "/api/v1/known";
  const old = { ...shape, paths: { [route]: { get: { summary: marker } } } };
  const snapshot = canonical(old);
  const result = await runSync(snapshot, {
    ...old,
    paths: {
      [route]: { get: { summary: marker, "x-private-fixture-key": 1 } },
    },
  });
  assert.equal(result.code, 1);
  assert.match(
    result.stderr,
    /operation metadata on documented route \/api\/v1\/known \(GET\)\./,
  );
  assert.doesNotMatch(result.stderr, /private-fixture-key/);
  assert.equal(result.document, snapshot);
});
