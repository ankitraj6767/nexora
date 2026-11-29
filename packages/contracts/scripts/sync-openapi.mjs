#!/usr/bin/env node
/**
 * Refreshes `openapi.json` from a running API, or checks that the committed copy still matches it.
 *
 * <h2>Why the document is committed</h2>
 * Type generation has to work without a running backend: `next build` needs these types, and so does
 * the CI job that only installs Node. Committing the document makes generation reproducible and
 * offline. The cost is that a committed copy can go stale, which is what `--check` is for.
 *
 * <h2>Why `--check` runs where the API runs</h2>
 * A stale document is exactly as dangerous as the hand-written types this package replaced: it
 * type-checks perfectly and describes a server that no longer exists. So the CI job that already has
 * the API booted re-fetches and fails if the committed copy differs, which turns "someone forgot to
 * run sync" from a silent runtime break into a red build with an obvious fix.
 *
 * Usage:
 *   node scripts/sync-openapi.mjs            # overwrite openapi.json from the running API
 *   node scripts/sync-openapi.mjs --check    # exit non-zero if it differs, write nothing
 */

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const DOCUMENT = join(HERE, "..", "openapi.json");

const API_URL = process.env.NEXORA_API_URL ?? "http://localhost:8080";
const DOCUMENT_PATH = process.env.NEXORA_OPENAPI_PATH ?? "/api/v1/openapi.json";
const checkOnly = process.argv.includes("--check");

/**
 * Serialises with sorted keys and a trailing newline.
 *
 * springdoc builds the document from a hash map, so key order is not stable between boots. Without
 * normalising, `--check` would fail on a reordering that means nothing and everyone would learn to
 * ignore it.
 */
function canonical(value) {
  return `${JSON.stringify(sortKeys(value), null, 2)}\n`;
}

function sortKeys(value) {
  if (Array.isArray(value)) {
    return value.map(sortKeys);
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, sortKeys(value[key])]),
    );
  }
  return value;
}

/**
 * Print where the strict comparison diverged, without printing API/log values or identifiers.
 * This is diagnostic only: permutations, formatting and every other mismatch still fail the gate.
 */
function reportDrift(committed, fetched) {
  if (committed.length + fetched.length > 16 * 1024 * 1024) {
    console.error(
      "Contract drift location unavailable: diagnostic size limit.",
    );
    return;
  }

  try {
    const oldDoc = sortKeys(JSON.parse(committed));
    const liveDoc = JSON.parse(fetched);
    if (canonical(oldDoc) === fetched) {
      console.error("Contract drift category: canonical formatting only.");
      return;
    }

    const methods = new Set([
      "get",
      "put",
      "post",
      "delete",
      "options",
      "head",
      "patch",
      "trace",
    ]);
    const documentedRoute =
      /^\/api\/v1(?:\/(?:[A-Za-z0-9_-]+|\{[A-Za-z][A-Za-z0-9_]*\}))+$/;
    let solePathAddition;
    let visited = 0;
    let truncated = false;
    const record = (value) =>
      value !== null && typeof value === "object" && !Array.isArray(value);
    function count(a, b, totals, scope, depth = 0, route, method) {
      if (Object.is(a, b)) return;
      if (++visited > 150_000 || depth > 64) {
        truncated = true;
        return;
      }
      if (Array.isArray(a) && Array.isArray(b)) {
        const left = a.map((item) => JSON.stringify(item));
        const right = b.map((item) => JSON.stringify(item));
        if (
          left.length === right.length &&
          left.every((item, index) => item === right[index])
        )
          return;
        if (left.length === right.length && left.length <= 256) {
          left.sort();
          right.sort();
          if (left.every((item, index) => item === right[index])) {
            totals.reorderedArrays += 1;
            return;
          }
        }
        totals.changed += 1;
        return;
      }
      if (record(a) && record(b)) {
        for (const key of Object.keys(a)) {
          if (visited > 150_000) break;
          if (!Object.hasOwn(b, key)) totals.removed += 1;
          else
            count(
              a[key],
              b[key],
              totals,
              scope,
              depth + 1,
              depth === 0 && scope === "paths" ? key : route,
              depth === 1 && methods.has(key) ? key : method,
            );
        }
        for (const key of Object.keys(b)) {
          if (!Object.hasOwn(a, key)) {
            totals.added += 1;
            if (scope === "paths" && totals.added === 1) {
              const operation = depth === 1 && methods.has(key) ? key : method;
              solePathAddition = {
                depth,
                route,
                operation,
              };
            }
          }
        }
        return;
      }
      totals.changed += 1;
    }

    function other({ paths: _paths, servers: _servers, components, ...root }) {
      if (!record(components)) return { ...root, components };
      const { schemas: _schemas, ...rest } = components;
      return { ...root, components: rest };
    }

    const sections = [
      ["paths", oldDoc.paths, liveDoc.paths],
      ["schemas", oldDoc.components?.schemas, liveDoc.components?.schemas],
      ["servers", oldDoc.servers, liveDoc.servers],
      ["other", other(oldDoc), other(liveDoc)],
    ];
    let onlyOnePathAddition = true;
    for (const [section, before, after] of sections) {
      const result = { added: 0, removed: 0, changed: 0, reorderedArrays: 0 };
      count(before, after, result, section);
      if (
        result.added !== (section === "paths" ? 1 : 0) ||
        result.removed ||
        result.changed ||
        result.reorderedArrays
      )
        onlyOnePathAddition = false;
      if (!Object.values(result).some(Boolean)) continue;
      console.error(
        `Contract drift ${section}: added=${result.added}, removed=${result.removed}, ` +
          `changed=${result.changed}, reordered arrays=${result.reorderedArrays}.`,
      );
    }
    if (truncated) {
      console.error("Contract drift location truncated by diagnostic bound.");
    } else if (onlyOnePathAddition && solePathAddition) {
      const { depth, route, operation } = solePathAddition;
      const kind =
        depth === 0
          ? "path item"
          : depth === 1 && operation
            ? "HTTP operation"
            : operation
              ? "operation metadata"
              : "path-item metadata";
      // A route is labelable only if it was encountered in the committed document;
      // never print an added route, added metadata key, or any live value.
      const label =
        route?.length <= 180 && documentedRoute.test(route)
          ? ` on documented route ${route}`
          : "";
      // Label an HTTP verb only when it, too, was already documented.
      const verb =
        label && operation && depth > 1 ? ` (${operation.toUpperCase()})` : "";
      console.error(`Contract sole addition scope: ${kind}${label}${verb}.`);
    }
  } catch {
    console.error(
      "Contract drift location unavailable: malformed comparison input.",
    );
  }
}

async function fetchDocument() {
  const url = `${API_URL}${DOCUMENT_PATH}`;
  let response;
  try {
    response = await fetch(url, { headers: { Accept: "application/json" } });
  } catch (cause) {
    throw new Error(
      `Could not reach ${url}. The API must be running:\n` +
        "  scripts/dev-up.sh\n" +
        "  cd backend/api && mvn spring-boot:run",
      { cause },
    );
  }

  if (!response.ok) {
    // 403 has a specific and previously non-obvious cause, so it gets a specific message.
    const hint =
      response.status === 403
        ? "\nA 403 means the authorization interceptor is denying springdoc. Framework-owned handlers " +
          "are exempted by declaring package in FrameworkOwnedHandlers."
        : "";
    throw new Error(`${url} returned ${response.status}.${hint}`);
  }

  return response.json();
}

const fetched = canonical(await fetchDocument());

if (checkOnly) {
  if (!existsSync(DOCUMENT)) {
    console.error(
      "openapi.json is missing. Run: pnpm --filter @nexora/contracts sync",
    );
    process.exit(1);
  }

  const committed = readFileSync(DOCUMENT, "utf8");
  if (committed !== fetched) {
    reportDrift(committed, fetched);
    console.error(
      "The committed openapi.json no longer matches the running API.\n" +
        "The API changed and the generated client was not regenerated, which is how a client type\n" +
        "silently stops describing the server.\n\n" +
        "Fix:\n" +
        "  pnpm --filter @nexora/contracts sync\n" +
        "  pnpm --filter @nexora/contracts build\n" +
        "  # then commit openapi.json and src/generated/openapi.d.ts",
    );
    process.exit(1);
  }

  console.log("openapi.json matches the running API.");
} else {
  writeFileSync(DOCUMENT, fetched);
  const parsed = JSON.parse(fetched);
  console.log(
    `openapi.json written: ${Object.keys(parsed.paths ?? {}).length} paths, ` +
      `${Object.keys(parsed.components?.schemas ?? {}).length} schemas.`,
  );
}
