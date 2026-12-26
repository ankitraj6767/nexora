import { expect, it } from 'vitest';
import {
  confirmedPhoneRegistrationPending,
  maskedRegistrationPhone,
  registrationPhone,
} from './phone-registration-receipts';
const number = '+10000000000';
it('normalizes only the existing full international spelling, with 00 and decoration but no guessed country', () => {
  expect(registrationPhone('001 000-000.0000')).toBe(number);
  expect(registrationPhone('+1 (000) 000-0000')).toBe(number);
  for (const invalid of [
    '10000000000',
    '+0000000',
    '+1000000000000000',
    '000000',
    '+1 ext 0000000000',
  ])
    expect(registrationPhone(invalid)).toBeNull();
});
it('requires exact native SMS mask and positive challenge lifetime, without revealing a fallback number', () => {
  const destinationHint = '+10•••••0000';
  expect(maskedRegistrationPhone(number)).toBe(destinationHint);
  const receipt = { channel: 'SMS', destinationHint, validForSeconds: 300 };
  expect(confirmedPhoneRegistrationPending(receipt, number)).toEqual({
    destinationHint,
    validForSeconds: 300,
  });
  for (const malformed of [
    null,
    [],
    {},
    { ...receipt, channel: 'EMAIL' },
    { ...receipt, destinationHint: number },
    { ...receipt, destinationHint: '+10•••••0001' },
    { ...receipt, validForSeconds: -1 },
  ])
    expect(confirmedPhoneRegistrationPending(malformed, number)).toBeNull();
});
