import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from './api';
import { checkedRoleMatrix, readRoleMatrix } from './role-matrix-read';
vi.mock('./api', async (original) => ({
  ...(await original<typeof import('./api')>()),
  api: vi.fn(),
}));
const roles = [
  ['SERVICE_ACCOUNT', 0, 'MACHINE'],
  ['USER', 0, 'PRODUCT'],
  ['BUSINESS', 1, 'PRODUCT'],
  ['CREATOR', 1, 'PRODUCT'],
  ['SUPPORT', 10, 'STAFF'],
  ['ANALYST', 15, 'STAFF'],
  ['MODERATOR', 20, 'STAFF'],
  ['SENIOR_MODERATOR', 30, 'STAFF'],
  ['OPERATIONS_ADMIN', 35, 'STAFF'],
  ['TRUST_SAFETY_ADMIN', 40, 'STAFF'],
  ['ADMIN', 50, 'STAFF'],
  ['SUPER_ADMIN', 60, 'BREAK_GLASS'],
] as const;
const matrix = roles.map(([role, rank, kind]) => {
  const staff = kind === 'STAFF' || kind === 'BREAK_GLASS';
  return {
    role,
    rank,
    kind,
    staff,
    requiresMfa: staff,
    requiresWebauthn: ['TRUST_SAFETY_ADMIN', 'ADMIN', 'SUPER_ADMIN'].includes(role),
    grantable: !['USER', 'SERVICE_ACCOUNT', 'SUPER_ADMIN'].includes(role),
    permissions: role === 'SERVICE_ACCOUNT' ? [] : ['native:synthetic:read'],
  };
});
beforeEach(() => vi.clearAllMocks());
it('accepts complete native role metadata and grants suggestions only from real boolean, not invented privileges', () => {
  const result = checkedRoleMatrix(matrix);
  expect(result).toEqual(matrix);
  expect(result?.filter((row) => row.grantable).map((row) => row.role)).not.toContain(
    'SUPER_ADMIN',
  );
  expect(result?.filter((row) => row.requiresWebauthn).map((row) => row.role)).toEqual([
    'TRUST_SAFETY_ADMIN',
    'ADMIN',
    'SUPER_ADMIN',
  ]);
});
it.each([
  [0, { grantable: true }, 'machine never grantable'],
  [1, { grantable: true }, 'USER never grantable'],
  [11, { grantable: true }, 'break glass never grantable'],
  [10, { requiresWebauthn: false }, 'hardware policy mismatch'],
  [9, { requiresMfa: false }, 'required factor false'],
  [6, { rank: 50 }, 'rank mismatch'],
  [4, { kind: 'PRODUCT' }, 'kind mismatch'],
  [8, { staff: 'true' }, 'staff nonboolean'],
  [2, { grantable: 'true' }, 'grantable nonboolean'],
  [0, { permissions: ['native:synthetic:read'] }, 'unexpected machine baseline'],
  [3, { permissions: ['native:synthetic:read', 'native:synthetic:read'] }, 'duplicate permissions'],
  [3, { permissions: ['z:synthetic:read', 'a:synthetic:read'] }, 'unordered permissions'],
  [3, { permissions: ['not a native permission key'] }, 'malformed permission'],
] as const)('rejects complete malformed matrix %s %s %s', (index, patch, label) => {
  const candidate = matrix.map((row, i) => (i === index ? { ...row, ...patch } : row));
  expect(checkedRoleMatrix(candidate), label).toBeNull();
});
it('denies incomplete or duplicated roster and does not infer a missing role or count', () => {
  expect(checkedRoleMatrix([])).toBeNull();
  expect(checkedRoleMatrix(matrix.slice(0, -1))).toBeNull();
  expect(checkedRoleMatrix(matrix.map((row, index) => (index === 0 ? matrix[1] : row)))).toBeNull();
  const swapped = [...matrix];
  [swapped[0], swapped[1]] = [swapped[1]!, swapped[0]!];
  expect(checkedRoleMatrix(swapped)).toBeNull();
});
it('uses exact native200, distinct denied vs malformed or unavailable', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(matrix)
    .mockResolvedValueOnce([])
    .mockRejectedValueOnce(
      new ApiError(403, { error: { code: 'FORBIDDEN', message: 'Denied' } }, 'Denied'),
    )
    .mockRejectedValueOnce(new Error('Synthetic outage'));
  expect(await readRoleMatrix()).toEqual({ status: 'ok', data: matrix });
  expect(api).toHaveBeenCalledWith('/api/v1/admin/permissions', {
    expectedStatus: 200,
    cache: 'no-store',
  });
  expect(await readRoleMatrix()).toMatchObject({ status: 'error' });
  expect(await readRoleMatrix()).toEqual({ status: 'forbidden' });
  expect(await readRoleMatrix()).toMatchObject({ status: 'error' });
});
