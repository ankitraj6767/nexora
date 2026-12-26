import { brand } from '@nexora/design-tokens';
import { expect, it } from 'vitest';
import { confirmedPhoneSignInRequest } from './phone-signin-receipts';
const receipt = {
  validFor: 'PT10M',
  notice: `If that number is on a ${brand.name} account, we've texted it a sign-in code.`,
};
it('accepts only a positive native lifetime and uniform anti-enumerating sign-in notice', () => {
  expect(confirmedPhoneSignInRequest(receipt)).toEqual(receipt);
  expect(confirmedPhoneSignInRequest({ ...receipt, validFor: 'PT45S' })).not.toBeNull();
  for (const invalid of [
    null,
    [],
    {},
    { ...receipt, validFor: 'PT0S' },
    { ...receipt, validFor: 'PT' },
    { ...receipt, validFor: 600 },
    { ...receipt, notice: 'We texted your account' },
    { ...receipt, notice: 'No account found' },
    { ...receipt, notice: '' },
  ])
    expect(confirmedPhoneSignInRequest(invalid)).toBeNull();
});
