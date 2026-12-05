import { promisify } from 'node:util';
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

const scryptAsync = promisify(scrypt);

const FORMAT_VERSION = 'v1';
const SALT_LENGTH = 16;
const DERIVED_KEY_LENGTH = 64;
const SCRYPT_PARAMETERS = Object.freeze({ N: 32_768, r: 8, p: 1 });
const MAX_MEMORY_COST = 524_288;
const MAX_PARALLELIZATION = 2;
const MEMORY_OVERHEAD = 1024 * 1024;
const MIN_SCRYPT_MEMORY = 32 * 1024 * 1024;
const MAX_STORED_HASH_LENGTH = 256;
const HASH_PATTERN =
  /^scrypt\$v1\$N=(\d+)\$r=(\d+)\$p=(\d+)\$dk=(\d+)\$([0-9a-f]{32})\$([0-9a-f]{128})$/;

function requirePassword(password) {
  if (typeof password !== 'string' || password.length === 0) {
    throw new TypeError('Password must be a non-empty string');
  }
}

function parseStoredHash(storedHash) {
  if (typeof storedHash !== 'string' || storedHash.length > MAX_STORED_HASH_LENGTH) return null;

  const match = HASH_PATTERN.exec(storedHash);
  if (!match) return null;

  const [, nText, rText, pText, keyLengthText, saltHex, hashHex] = match;
  const N = Number(nText);
  const r = Number(rText);
  const p = Number(pText);
  const keyLength = Number(keyLengthText);

  if (
    String(N) !== nText ||
    String(r) !== rText ||
    String(p) !== pText ||
    String(keyLength) !== keyLengthText ||
    keyLength !== DERIVED_KEY_LENGTH ||
    N < SCRYPT_PARAMETERS.N ||
    (N & (N - 1)) !== 0 ||
    r < SCRYPT_PARAMETERS.r ||
    p < SCRYPT_PARAMETERS.p ||
    p > MAX_PARALLELIZATION ||
    N * r > MAX_MEMORY_COST
  ) {
    return null;
  }

  return {
    parameters: { N, r, p },
    salt: Buffer.from(saltHex, 'hex'),
    hash: Buffer.from(hashHex, 'hex'),
  };
}

async function deriveKey(password, salt, parameters) {
  const maxmem = Math.max(
    MIN_SCRYPT_MEMORY,
    128 * parameters.N * parameters.r + MEMORY_OVERHEAD,
  );
  return scryptAsync(password, salt, DERIVED_KEY_LENGTH, { ...parameters, maxmem });
}

export async function hashPassword(password) {
  requirePassword(password);

  const salt = randomBytes(SALT_LENGTH);
  const derivedKey = await deriveKey(password, salt, SCRYPT_PARAMETERS);

  return [
    'scrypt',
    FORMAT_VERSION,
    `N=${SCRYPT_PARAMETERS.N}`,
    `r=${SCRYPT_PARAMETERS.r}`,
    `p=${SCRYPT_PARAMETERS.p}`,
    `dk=${DERIVED_KEY_LENGTH}`,
    salt.toString('hex'),
    derivedKey.toString('hex'),
  ].join('$');
}

export async function verifyPassword(password, storedHash) {
  requirePassword(password);

  const parsed = parseStoredHash(storedHash);
  if (!parsed) return false;

  const candidate = await deriveKey(password, parsed.salt, parsed.parameters);
  return timingSafeEqual(candidate, parsed.hash);
}
