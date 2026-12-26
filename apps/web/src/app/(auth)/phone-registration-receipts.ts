/** Mirrors the native identity PhoneNumber spelling for registration receipt correlation.
 * No default country, prefix guess, or real delivery is performed here. */
export function registrationPhone(raw: string): string | null {
  let value = raw.trim().replace(/[\s\-().]/g, '');
  if (value.startsWith('00')) value = '+' + value.slice(2);
  return /^\+[1-9][0-9]{6,14}$/.test(value) ? value : null;
}
export function maskedRegistrationPhone(number: string): string {
  const tail = 4;
  const head = Math.min(3, number.length - tail);
  return (
    number.slice(0, head) +
    '•'.repeat(Math.max(0, number.length - head - tail)) +
    number.slice(-tail)
  );
}
export function confirmedPhoneRegistrationPending(
  value: unknown,
  number: string,
): { destinationHint: string; validForSeconds: number } | null {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    registrationPhone(number) !== number
  )
    return null;
  const receipt = value as Record<string, unknown>;
  if (
    receipt.channel !== 'SMS' ||
    receipt.destinationHint !== maskedRegistrationPhone(number) ||
    typeof receipt.validForSeconds !== 'number' ||
    !Number.isSafeInteger(receipt.validForSeconds) ||
    receipt.validForSeconds <= 0
  )
    return null;
  return { destinationHint: receipt.destinationHint, validForSeconds: receipt.validForSeconds };
}
