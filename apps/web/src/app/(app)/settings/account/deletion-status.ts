import { api } from '@/lib/api';
import { createHash } from 'node:crypto';

type DeletionPhase = 'RECEIVED' | 'VERIFIED' | 'IN_PROGRESS';

export type DeletionStatus =
  | { kind: 'none' }
  | { kind: 'unavailable' }
  | { kind: 'open'; phase: DeletionPhase; effectiveAt?: string; marker: string };

const unavailable: DeletionStatus = { kind: 'unavailable' };
const phases = new Set<DeletionPhase>(['RECEIVED', 'VERIFIED', 'IN_PROGRESS']);
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const instant = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/;

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function validInstant(value: unknown): value is string {
  if (typeof value !== 'string' || !instant.test(value)) return false;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 19) === value.slice(0, 19);
}

function decode(value: unknown): DeletionStatus {
  if (!record(value)) return unavailable;
  if (value.state === 'NONE' && !Object.hasOwn(value, 'request')) return { kind: 'none' };
  if (value.state !== 'OPEN' || !record(value.request)) return unavailable;

  const { requestId, phase, effectiveAt, cancellable } = value.request;
  if (
    typeof requestId !== 'string' ||
    !uuid.test(requestId) ||
    typeof phase !== 'string' ||
    !phases.has(phase as DeletionPhase) ||
    cancellable !== (phase !== 'IN_PROGRESS') ||
    (effectiveAt !== undefined && !validInstant(effectiveAt))
  ) {
    return unavailable;
  }

  // The native exact owner identity is the authenticated endpoint, not a value supplied by the client.
  // Keep the raw request ID server-side. A domain-separated, noncredential marker lets the
  // cancel action reject an obsolete view without disclosing the request ID.
  return {
    kind: 'open',
    phase: phase as DeletionPhase,
    marker: createHash('sha256')
      .update('nexora.deletion.request.v1\0')
      .update(requestId)
      .digest('hex'),
    ...(phase === 'VERIFIED' && typeof effectiveAt === 'string' ? { effectiveAt } : {}),
  };
}

/** One authenticated SSR read. Never use capped history or automatically retry/refresh this status. */
export async function loadDeletionStatus(): Promise<DeletionStatus> {
  try {
    const data = await api<unknown>('/api/v1/users/me/deletion-status', {
      cache: 'no-store',
      noRetry: true,
      rejectRedirect: true,
      expectedStatus: 200,
      boundedJsonBytes: 2048,
      signal: AbortSignal.timeout(5000),
      onHeaders(headers) {
        const directives = (headers.get('cache-control') ?? '')
          .toLowerCase()
          .split(',')
          .map((item) => item.trim());
        if (
          !directives.includes('private') ||
          !directives.includes('no-store') ||
          headers.has('content-range')
        ) {
          throw new Error('Unusable private status response');
        }
      },
    });
    return decode(data);
  } catch {
    return unavailable;
  }
}
