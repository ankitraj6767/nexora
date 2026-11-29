import assert from 'node:assert/strict';
import { test } from 'node:test';
import { uniqueAccount } from './account.ts';

test('registration fixture keeps valid handles and the complete random suffix', () => {
  const accounts = Array.from({ length: 64 }, () => uniqueAccount('e2esearchlink'));
  assert.equal(new Set(accounts.map((account) => account.handle)).size, accounts.length);
  for (const account of accounts) {
    assert.match(account.handle, /^[a-z0-9]{3,24}$/);
    assert.match(account.handle, /^e2esearchlin[a-f0-9]{12}$/);
    assert.equal(account.email, account.handle + '@nexora.test');
  }
  assert.throws(() => uniqueAccount('Upper case'), /prefix/);
});
