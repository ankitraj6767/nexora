import { emailUuid } from './email-receipts';

export interface ExpectedPhone {
  number: string | null;
  confirmWith: 'password' | 'step-up';
}

function row(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function isPhoneMask(value: unknown): value is string {
  return typeof value === 'string' && /^\+[1-9]\d•{1,9}\d{4}$/u.test(value);
}

export function readPhoneState(value: unknown): ExpectedPhone | null {
  const state = row(value);
  if (
    state?.available !== true ||
    (state.confirmWith !== 'password' && state.confirmWith !== 'step-up')
  )
    return null;
  const number = state.number ?? null;
  if (number !== null && !isPhoneMask(number)) return null;
  if (
    number === null
      ? state.lastDigits != null
      : state.lastDigits != null && state.lastDigits !== number.slice(-2)
  )
    return null;
  return { number, confirmWith: state.confirmWith };
}

export function validExpectedPhone(value: unknown): value is ExpectedPhone {
  const state = row(value);
  return (
    (state?.confirmWith === 'password' || state?.confirmWith === 'step-up') &&
    (state.number === null || isPhoneMask(state.number))
  );
}

export function validPhoneInput(raw: unknown): raw is string {
  if (typeof raw !== 'string' || raw !== raw.trim() || raw.length > 32) return false;
  const cleaned = raw.replace(/[\s\-().\u00a0]/g, '').replace(/^00/, '+');
  return /^\+[1-9][0-9]{6,14}$/.test(cleaned);
}

function positiveDuration(raw: unknown): boolean {
  if (typeof raw !== 'string') return false;
  const parts = /^PT(?:(\d{1,2})H)?(?:(\d{1,2})M)?(?:(\d{1,2}(?:\.\d{1,9})?)S)?$/.exec(raw);
  if (!parts) return false;
  const seconds = Number(parts[1] ?? 0) * 3600 + Number(parts[2] ?? 0) * 60 + Number(parts[3] ?? 0);
  return seconds > 0 && seconds <= 86400;
}

export function readPhoneRequest(
  value: unknown,
  replacing: boolean,
): { changeId: string | null; notice: string } | null {
  const receipt = row(value);
  if (
    !receipt ||
    !positiveDuration(receipt.validFor) ||
    typeof receipt.notice !== 'string' ||
    receipt.notice.trim() === '' ||
    receipt.notice.length > 500
  )
    return null;
  if (replacing) {
    if (typeof receipt.changeId !== 'string' || !emailUuid.test(receipt.changeId)) return null;
    return { changeId: receipt.changeId, notice: receipt.notice };
  }
  return receipt.changeId == null ? { changeId: null, notice: receipt.notice } : null;
}

export function validPhoneChangeId(value: unknown, replacing: boolean): value is string | null {
  return replacing ? typeof value === 'string' && emailUuid.test(value) : value === null;
}
