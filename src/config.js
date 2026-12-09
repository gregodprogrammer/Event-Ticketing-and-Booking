import { fileURLToPath } from 'node:url';

const configuredAccessTokenSecret = process.env.ACCESS_TOKEN_SECRET;
if (
  process.env.NODE_ENV === 'production' &&
  (
    typeof configuredAccessTokenSecret !== 'string' ||
    configuredAccessTokenSecret.trim() === '' ||
    configuredAccessTokenSecret.length < 32
  )
) {
  throw new Error('ACCESS_TOKEN_SECRET must be configured with at least 32 characters in production');
}
export const ACCESS_TOKEN_SECRET =
  typeof configuredAccessTokenSecret === 'string' && configuredAccessTokenSecret.trim() !== ''
    ? configuredAccessTokenSecret
    : 'local-development-only-access-token-secret';

const configuredTicketTokenSecret = process.env.TICKET_TOKEN_SECRET;
if (
  process.env.NODE_ENV === 'production' &&
  (
    typeof configuredTicketTokenSecret !== 'string' ||
    configuredTicketTokenSecret.trim() === '' ||
    configuredTicketTokenSecret.length < 32
  )
) {
  throw new Error('TICKET_TOKEN_SECRET must be configured with at least 32 characters in production');
}
export const TICKET_TOKEN_SECRET =
  typeof configuredTicketTokenSecret === 'string' && configuredTicketTokenSecret.trim() !== ''
    ? configuredTicketTokenSecret
    : 'local-development-only-ticket-token-secret';

if (ACCESS_TOKEN_SECRET === TICKET_TOKEN_SECRET) {
  throw new Error('ACCESS_TOKEN_SECRET and TICKET_TOKEN_SECRET must be different');
}

const portValue = process.env.PORT;
export const PORT = portValue === undefined || portValue === '' ? 3000 : Number(portValue);

if (!Number.isInteger(PORT) || PORT < 0 || PORT > 65535) {
  throw new RangeError('PORT must be an integer between 0 and 65535');
}

// Where the server keeps its SQLite file. data/ is in .gitignore.
const DEFAULT_DATABASE_PATH = fileURLToPath(new URL('../data/ticketing.db', import.meta.url));
export const DATABASE_PATH = process.env.DATABASE_PATH || DEFAULT_DATABASE_PATH;

function positiveDuration(name, fallback) {
  const value = process.env[name];
  if (value === undefined || value === '') return fallback;
  const duration = Number(value);
  if (!Number.isSafeInteger(duration) || duration <= 0) {
    throw new RangeError(`${name} must be a positive integer number of milliseconds`);
  }
  return duration;
}

export const BOOKING_HOLD_DURATION_MS = positiveDuration(
  'BOOKING_HOLD_DURATION_MS',
  15 * 60 * 1000,
);
export const WAITLIST_OFFER_DURATION_MS = positiveDuration(
  'WAITLIST_OFFER_DURATION_MS',
  10 * 60 * 1000,
);
export const MAINTENANCE_INTERVAL_MS = positiveDuration('MAINTENANCE_INTERVAL_MS', 30 * 1000);

function positiveInteger(name, fallback) {
  const value = process.env[name];
  if (value === undefined || value === '') return fallback;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new RangeError(`${name} must be a positive integer`);
  }
  return parsed;
}

export const LOGIN_RATE_LIMIT = positiveInteger('LOGIN_RATE_LIMIT', 10);
export const CHECKIN_RATE_LIMIT = positiveInteger('CHECKIN_RATE_LIMIT', 30);
export const RATE_LIMIT_WINDOW_MS = positiveDuration('RATE_LIMIT_WINDOW_MS', 60_000);
