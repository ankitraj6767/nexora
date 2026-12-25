import { describe, expect, it } from 'vitest';
import { parseRequestHistory, requestTypeLabels } from './request-history';

const base = {
  requestId: '0191bedb-95c0-7000-8000-000000000001',
  type: 'EXPORT',
  status: 'IN_PROGRESS',
  createdAt: '2026-11-30T00:00:00Z',
  cancellable: false,
  downloadable: false,
  effectiveAt: null,
  downloadExpiresAt: null,
  completedAt: null,
  exportPartCount: null,
  failureReason: null,
};

describe('account data request history', () => {
  it('preserves an authoritative empty list and handles native nullable metadata', () => {
    expect(parseRequestHistory([])).toEqual([]);
    expect(parseRequestHistory([base])).toMatchObject([
      { requestId: base.requestId, type: 'EXPORT', status: 'IN_PROGRESS', exportPartCount: null },
    ]);
  });

  it.each([
    ['CORRECTION', 'accountData.typeCorrection'],
    ['RESTRICTION', 'accountData.typeRestriction'],
    ['OBJECTION', 'accountData.typeObjection'],
    ['DELETION', 'accountData.typeDeletion'],
  ] as const)('labels %s as its own request instead of deletion', (type, key) => {
    const value = parseRequestHistory([{ ...base, type, status: 'PARTIALLY_FULFILLED' }]);
    expect(value?.[0]?.type).toBe(type);
    expect(requestTypeLabels[type]).toBe(key);
  });

  const malformed: unknown[] = [
    null,
    {},
    [null],
    [{ ...base, type: 'OTHER' }],
    [{ ...base, status: 'SCHEDULED' }],
    [{ ...base, createdAt: 'unknown date' }],
    [{ ...base, downloadable: 'false' }],
    [{ ...base, downloadable: true }],
    [{ ...base, effectiveAt: 34 }],
    [{ ...base, exportPartCount: 0 }],
    [{ ...base, exportPartCount: 10001 }],
    [base, { ...base, requestId: base.requestId.toUpperCase() }],
  ];
  it.each(malformed.map((payload) => ({ payload })))(
    'does not pretend uncertain history is complete: $payload',
    ({ payload }) => {
      expect(parseRequestHistory(payload)).toBeNull();
    },
  );

  it('accepts an exact ready export and keeps a pending deletion distinct', () => {
    const value = parseRequestHistory([
      {
        ...base,
        status: 'COMPLETED',
        downloadExpiresAt: '2026-12-04T12:00:00Z',
        downloadable: true,
        exportPartCount: 2,
      },
      {
        ...base,
        requestId: '0191bedb-95c0-7000-8000-000000000002',
        type: 'DELETION',
        status: 'VERIFIED',
        cancellable: true,
      },
    ]);
    expect(value?.[0]?.downloadable).toBe(true);
    expect(value?.[0]?.exportPartCount).toBe(2);
    expect(value?.[1]?.type).toBe('DELETION');
    expect(value?.[1]?.cancellable).toBe(true);
  });
});
