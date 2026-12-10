// Build 10: the pure rules for reading booking lists.
//
// The dashboards accept query strings from the internet, so every value is
// parsed and checked here before it reaches a repository. Nothing in this file
// touches HTTP, SQL or storage, and the answers are the same every time, which
// is what lets the memory repository and SQLite agree exactly.

import { BOOKING_STATES } from './bookingStateMachine.js';
import { DomainError } from './errors.js';

export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 100;
export const MAX_PAGE = 10_000;
export const DEFAULT_SORT = 'createdAt';
export const DEFAULT_ORDER = 'desc';
export const MAX_IDENTIFIER_LENGTH = 128;
export const MAX_REFERENCE_QUERY_LENGTH = 32;

// The only sort keys a client may ask for. Anything else is refused, so a
// query string can never pick an arbitrary column or expression.
export const SORT_FIELDS = Object.freeze(['createdAt', 'paidAt', 'amountCents']);
export const SORT_ORDERS = Object.freeze(['asc', 'desc']);

export const ATTENDEE_FILTERS = Object.freeze([
  'status',
  'eventId',
  'from',
  'to',
  'q',
  'sort',
  'order',
  'page',
  'pageSize',
]);

// An organizer's own list is scoped by the authenticated account, so it may
// still narrow to one of their events but never name an organizer.
export const ORGANIZER_FILTERS = ATTENDEE_FILTERS;

export const ORGANIZER_EVENT_FILTERS = Object.freeze([
  'status',
  'from',
  'to',
  'q',
  'sort',
  'order',
  'page',
  'pageSize',
]);

export const ADMIN_FILTERS = Object.freeze([
  'status',
  'eventId',
  'organizerId',
  'attendeeId',
  'from',
  'to',
  'q',
  'sort',
  'order',
  'page',
  'pageSize',
]);

const KNOWN_PARAMETERS = new Set([
  'status',
  'eventId',
  'organizerId',
  'attendeeId',
  'from',
  'to',
  'q',
  'sort',
  'order',
  'page',
  'pageSize',
]);

function validationError(message) {
  return new DomainError('VALIDATION', message);
}

function isAbsent(value) {
  return value === undefined || value === null || value === '';
}

function requireString(value, field) {
  if (typeof value !== 'string') throw validationError(`${field} must be text`);
  return value;
}

function parseStatus(value) {
  const status = requireString(value, 'status').trim();
  if (!BOOKING_STATES.includes(status)) {
    throw validationError(`status must be one of ${BOOKING_STATES.join(', ')}`);
  }
  return status;
}

function parseIdentifier(value, field) {
  const text = requireString(value, field).trim();
  if (text === '' || text.length > MAX_IDENTIFIER_LENGTH || /\s/.test(text)) {
    throw validationError(
      `${field} must be a non-empty value of at most ${MAX_IDENTIFIER_LENGTH} characters`,
    );
  }
  return text;
}

function parseTimestamp(value, field) {
  const date = new Date(requireString(value, field));
  if (Number.isNaN(date.getTime())) {
    throw validationError(`${field} must be a valid ISO 8601 timestamp`);
  }
  return date.toISOString();
}

function parsePositiveInteger(value, field, maximum) {
  const text = requireString(value, field).trim();
  if (!/^\d+$/.test(text)) {
    throw validationError(`${field} must be a whole number between 1 and ${maximum}`);
  }
  const number = Number(text);
  if (!Number.isSafeInteger(number) || number < 1 || number > maximum) {
    throw validationError(`${field} must be a whole number between 1 and ${maximum}`);
  }
  return number;
}

function parseSort(value) {
  const sort = requireString(value, 'sort').trim();
  if (!SORT_FIELDS.includes(sort)) {
    throw validationError(`sort must be one of ${SORT_FIELDS.join(', ')}`);
  }
  return sort;
}

function parseOrder(value) {
  const order = requireString(value, 'order').trim().toLowerCase();
  if (!SORT_ORDERS.includes(order)) {
    throw validationError(`order must be one of ${SORT_ORDERS.join(', ')}`);
  }
  return order;
}

// Booking references are A-Z and 2-9. A prefix search is enough for support
// work, and refusing other characters means no LIKE wildcards can get through.
function parseReferenceQuery(value) {
  const text = requireString(value, 'q').trim().toUpperCase();
  if (!new RegExp(`^[A-Z0-9]{1,${MAX_REFERENCE_QUERY_LENGTH}}$`).test(text)) {
    throw validationError(
      `q must be 1 to ${MAX_REFERENCE_QUERY_LENGTH} letters or digits of a booking reference`,
    );
  }
  return text;
}

/**
 * Turn an HTTP query object into the one shape the repositories accept.
 *
 * Unknown parameters are refused rather than ignored: silently dropping
 * `organizerId` on an attendee endpoint would hide a mistake, and accepting it
 * would invite an authorization bug later.
 */
export function parseBookingQuery(rawQuery = {}, { allowed = ADMIN_FILTERS } = {}) {
  if (rawQuery === null || typeof rawQuery !== 'object' || Array.isArray(rawQuery)) {
    throw validationError('Query parameters must be an object');
  }
  const permitted = new Set(allowed);
  for (const key of Object.keys(rawQuery)) {
    if (!permitted.has(key)) {
      throw validationError(
        KNOWN_PARAMETERS.has(key)
          ? `${key} is not supported for this endpoint`
          : `Unknown query parameter: ${key}`,
      );
    }
  }

  const filters = {};
  if (!isAbsent(rawQuery.status)) filters.status = parseStatus(rawQuery.status);
  if (!isAbsent(rawQuery.eventId)) filters.eventId = parseIdentifier(rawQuery.eventId, 'eventId');
  if (!isAbsent(rawQuery.organizerId)) {
    filters.organizerId = parseIdentifier(rawQuery.organizerId, 'organizerId');
  }
  if (!isAbsent(rawQuery.attendeeId)) {
    filters.attendeeId = parseIdentifier(rawQuery.attendeeId, 'attendeeId');
  }
  if (!isAbsent(rawQuery.from)) filters.from = parseTimestamp(rawQuery.from, 'from');
  if (!isAbsent(rawQuery.to)) filters.to = parseTimestamp(rawQuery.to, 'to');
  if (!isAbsent(rawQuery.q)) filters.referencePrefix = parseReferenceQuery(rawQuery.q);

  if (filters.from !== undefined && filters.to !== undefined && filters.from > filters.to) {
    throw validationError('from must be the same as or earlier than to');
  }

  const page = isAbsent(rawQuery.page)
    ? 1
    : parsePositiveInteger(rawQuery.page, 'page', MAX_PAGE);
  const pageSize = isAbsent(rawQuery.pageSize)
    ? DEFAULT_PAGE_SIZE
    : parsePositiveInteger(rawQuery.pageSize, 'pageSize', MAX_PAGE_SIZE);
  const sort = isAbsent(rawQuery.sort) ? DEFAULT_SORT : parseSort(rawQuery.sort);
  const order = isAbsent(rawQuery.order) ? DEFAULT_ORDER : parseOrder(rawQuery.order);

  return {
    filters,
    sort,
    order,
    page,
    pageSize,
    // One extra row is fetched so the service can tell whether another page
    // exists without running a second COUNT query.
    limit: pageSize + 1,
    offset: (page - 1) * pageSize,
  };
}

/**
 * The shared filter rule. The memory repository uses this directly; the SQLite
 * repository writes the same conditions in SQL. The parity tests run both
 * repositories against the same fixtures and expect identical rows.
 */
export function matchesBookingFilters(row, filters = {}) {
  if (filters.status !== undefined && row.status !== filters.status) return false;
  if (filters.eventId !== undefined && row.eventId !== filters.eventId) return false;
  if (filters.organizerId !== undefined && row.organizerId !== filters.organizerId) return false;
  if (filters.attendeeId !== undefined && row.attendeeId !== filters.attendeeId) return false;
  if (filters.from !== undefined && !(row.createdAt >= filters.from)) return false;
  if (filters.to !== undefined && !(row.createdAt <= filters.to)) return false;
  if (
    filters.referencePrefix !== undefined &&
    !String(row.reference).toUpperCase().startsWith(filters.referencePrefix)
  ) {
    return false;
  }
  return true;
}

function compareText(left, right) {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

/**
 * Newest first by default. Missing values (an unpaid booking has no `paidAt`)
 * sort last in both directions, matching the SQLite `ORDER BY` clause.
 * The booking reference breaks every tie, so pages never overlap or skip rows.
 */
export function sortBookingRows(rows, sort = DEFAULT_SORT, order = DEFAULT_ORDER) {
  const direction = order === 'asc' ? 1 : -1;
  return [...rows].sort((left, right) => {
    const a = left[sort];
    const b = right[sort];
    const aMissing = a === null || a === undefined;
    const bMissing = b === null || b === undefined;
    if (aMissing && bMissing) return compareText(left.reference, right.reference);
    if (aMissing) return 1;
    if (bMissing) return -1;
    if (a < b) return -1 * direction;
    if (a > b) return 1 * direction;
    return compareText(left.reference, right.reference);
  });
}
