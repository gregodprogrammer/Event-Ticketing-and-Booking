import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { hashPassword, verifyPassword } from '../src/lib/password.js';

describe('password utility', () => {
  it('stores a versioned scrypt hash instead of the password', async () => {
    const password = 'correct horse battery staple';
    const storedHash = await hashPassword(password);

    assert.notEqual(storedHash, password);
    assert.match(
      storedHash,
      /^scrypt\$v1\$N=32768\$r=8\$p=1\$dk=64\$[0-9a-f]{32}\$[0-9a-f]{128}$/,
    );
    assert.equal(storedHash.includes(password), false);
  });

  it('verifies the correct password', async () => {
    const storedHash = await hashPassword('correct horse battery staple');

    assert.equal(await verifyPassword('correct horse battery staple', storedHash), true);
  });

  it('rejects an incorrect password', async () => {
    const storedHash = await hashPassword('correct horse battery staple');

    assert.equal(await verifyPassword('incorrect password', storedHash), false);
  });

  it('uses a fresh random salt for each hash', async () => {
    const first = await hashPassword('same password');
    const second = await hashPassword('same password');

    assert.notEqual(first, second);
    assert.notEqual(first.split('$')[6], second.split('$')[6]);
  });

  it('returns false for malformed or unsupported stored hashes', async () => {
    const validHash = await hashPassword('correct horse battery staple');
    const unsupportedVersion = validHash.replace('$v1$', '$v2$');

    for (const storedHash of [
      '',
      'not-a-hash',
      null,
      validHash.slice(0, -1),
      unsupportedVersion,
      validHash.replace('$N=32768$', '$N=999999999999999999999999$'),
      validHash.replace('$dk=64$', '$dk=32$'),
    ]) {
      assert.equal(await verifyPassword('correct horse battery staple', storedHash), false);
    }
  });

  it('rejects empty or non-string passwords', async () => {
    for (const password of ['', 123, null, undefined]) {
      await assert.rejects(hashPassword(password), TypeError);
      await assert.rejects(verifyPassword(password, 'malformed'), TypeError);
    }
  });
});
