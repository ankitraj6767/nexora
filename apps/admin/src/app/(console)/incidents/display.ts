import type { IncidentSeverity, IncidentStatus } from '@/lib/types';

export const SEVERITIES: readonly { value: IncidentSeverity; label: string; note: string }[] = [
  { value: 'SEV1', label: 'SEV1', note: 'Platform down, or data at risk. Page everyone.' },
  { value: 'SEV2', label: 'SEV2', note: 'A major feature broken for many people.' },
  { value: 'SEV3', label: 'SEV3', note: 'Degraded, or broken for a few. Business hours.' },
  { value: 'SEV4', label: 'SEV4', note: 'Minor; no user impact worth paging for.' },
];

export const STATUSES: readonly { value: IncidentStatus; label: string; note: string }[] = [
  { value: 'OPEN', label: 'Open', note: 'User impact is ongoing.' },
  {
    value: 'MITIGATED',
    label: 'Mitigated',
    note: 'Impact has stopped; the cause is still being worked.',
  },
  { value: 'RESOLVED', label: 'Resolved', note: 'Fixed. Re-open it if it relapses.' },
];

export function severityPill(severity: IncidentSeverity): string {
  switch (severity) {
    case 'SEV1':
      return 'nx-pill-danger';
    case 'SEV2':
      return 'nx-pill-warning';
    default:
      return 'nx-pill-neutral';
  }
}

export function statusPill(status: IncidentStatus): string {
  switch (status) {
    case 'OPEN':
      return 'nx-pill-danger';
    case 'MITIGATED':
      return 'nx-pill-warning';
    default:
      return 'nx-pill-success';
  }
}

/** "2 h 15 min" between two instants, or since `from` when `to` is absent. */
export function duration(from: string, to: string | null): string {
  const ms = (to ? new Date(to).getTime() : Date.now()) - new Date(from).getTime();
  if (!Number.isFinite(ms) || ms < 0) {
    return '—';
  }
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) {
    return `${minutes} min`;
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 48) {
    return `${hours} h ${minutes % 60} min`;
  }
  return `${Math.floor(hours / 24)} d ${hours % 24} h`;
}
