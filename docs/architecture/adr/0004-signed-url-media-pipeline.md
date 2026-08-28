# ADR 0004 — Media moves through signed URLs, never through the API

- **Status:** Accepted
- **Date:** 2026-08-27
- **Deciders:** Staff Backend Engineer, Cybersecurity Architect, DevOps/SRE Engineer

## Context

A social product is mostly bytes. A single 512 MiB video upload proxied through an application pod
occupies a request thread and a connection for minutes, consumes memory for buffering, and makes
autoscaling react to bandwidth rather than to computation. Serving media through the app tier is
worse: it puts CDN-scale egress on origin instances.

## Decision

**Bytes never transit the API.** Uploads go client → S3 with a presigned PUT; reads go
CDN → client with a signed URL. The API only ever authorizes, issues signatures, and tracks state.

### Upload

1. `POST /api/v1/media/upload-tickets` — the API authorizes (`media:upload:ticket:create`,
   `UploadRateWithinBudget`, `DeclaredTypeAllowed`), generates the object key **server-side** as
   `{ownerId}/{mediaId}/original.{ext}`, and returns a presigned PUT.
2. The presign pins `Content-Type` and exact `Content-Length`, allows exactly one object, and
   expires in 15 minutes (`NEXORA_SIGNED_UPLOAD_TTL`).
3. Bytes land in `nexora-uploads` — private, no CDN origin, 24-hour lifecycle for orphans.
4. `POST /api/v1/media/{id}/complete` marks `UPLOADED` and appends `MediaUploaded` to the outbox.
5. The media worker validates magic bytes against the declared type, runs `ImageBombGuard`, runs the
   configured malware scanner, strips all metadata except orientation, produces variants, copies to
   `nexora-media`, and marks `READY`.

### Read

`GET /api/v1/media/{id}/url` runs the privacy gate for **this viewer, right now**, then mints a
signed URL scoped to one object: 5 minutes for private media, 60 minutes for `PUBLIC`.

## Alternatives considered

| Alternative                         | Why rejected                                                                                                                           |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Proxy uploads through the API       | Thread and memory exhaustion; a 512 MiB upload is a denial-of-service primitive; autoscaling signal becomes bandwidth                  |
| Client chooses the object key       | Lets a client write outside its own prefix or overwrite another user's object                                                          |
| Public bucket with unguessable keys | Security by obscurity; a leaked URL is permanent; no revocation when a friendship ends or a block is created                           |
| Long-lived signed URLs (hours/days) | A shared URL outlives the permission that granted it. 5 minutes bounds the damage and forces re-authorization on refresh               |
| Direct-to-CDN upload                | CDNs are read paths; upload semantics and validation belong at the origin of truth                                                     |
| Validate in the browser/app only    | The client is untrusted. Validation is a worker responsibility, and the bucket the client writes to is never the bucket the CDN serves |

## Consequences

**Positive.** The API tier scales on requests, not bytes. Upload throughput is S3's problem.
Revocation is real: losing access means the next `GET /media/{id}/url` returns `404`. Two-bucket
separation means unvalidated bytes are never reachable from the CDN. Metadata stripping removes the
EXIF-GPS deanonymisation class of bug by construction.

**Negative.** Three round trips to upload one file, and the client must handle a `PROCESSING` state.
We surface that honestly with real progress and an ETA rather than pretending the post is published.
A signed URL can still be forwarded within its 5-minute window, and anyone who can see media can
screenshot it — we say so in the UI rather than implying otherwise. Presign issuance is a rate-limit
surface of its own.

**Neutral.** `platform.storage.ObjectStoragePort` has a local-filesystem implementation so
development works without MinIO, and MinIO covers the S3 path locally.

## Revisit when

Multipart upload for large videos becomes necessary (over ~512 MiB), or resumable uploads are
needed for the patchy-network case — both are extensions of this decision, not departures from it.
