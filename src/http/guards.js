import { DomainError } from '../domain/errors.js';
import { verifyAccessToken } from '../lib/token.js';

const USER_ROLES = new Set(['attendee', 'organizer', 'staff', 'admin']);
const AUTHENTICATION_ERROR_MESSAGE = 'Authentication is required';
const AUTHORIZATION_ERROR_MESSAGE = 'You do not have permission to access this resource';

function requireHandler(handler) {
  if (typeof handler !== 'function') {
    throw new TypeError('A guard requires a handler function');
  }
}

function unauthenticatedError() {
  return new DomainError('UNAUTHENTICATED', AUTHENTICATION_ERROR_MESSAGE);
}

export function createAuthGuards({ repository, tokenSecret, now } = {}) {
  if (typeof tokenSecret !== 'string' || tokenSecret.trim() === '') {
    throw new TypeError('tokenSecret must be a non-empty string');
  }
  if (typeof repository?.findUserById !== 'function') {
    throw new TypeError('repository.findUserById must be a function');
  }
  if (now !== undefined && typeof now !== 'function' && !Number.isSafeInteger(now)) {
    throw new TypeError('now must be an integer timestamp or a function returning one');
  }

  const currentTime = () => {
    if (typeof now === 'function') return now();
    return now ?? Math.floor(Date.now() / 1000);
  };

  function requireUser(handler) {
    requireHandler(handler);

    return async (context) => {
      const authorization = context?.request?.headers?.authorization;
      if (typeof authorization !== 'string') throw unauthenticatedError();

      const match = /^Bearer[ \t]+(\S+)$/i.exec(authorization);
      if (!match) throw unauthenticatedError();

      const claims = verifyAccessToken(match[1], tokenSecret, currentTime());
      const account = await repository.findUserById(claims.sub);
      if (!account || account.status !== 'active' || !USER_ROLES.has(account.role)) {
        throw unauthenticatedError();
      }
      const user = { id: account.id, role: account.role };
      return handler({ ...context, user });
    };
  }

  function withOptionalUser(handler) {
    requireHandler(handler);
    const authenticatedHandler = requireUser(handler);

    return async (context) => {
      if (context?.request?.headers?.authorization === undefined) {
        return handler({ ...context, user: null });
      }
      return authenticatedHandler(context);
    };
  }

  function requireRole(allowedRoles, handler) {
    if (!Array.isArray(allowedRoles) || allowedRoles.length === 0) {
      throw new TypeError('allowedRoles must be a non-empty array');
    }
    for (const role of allowedRoles) {
      if (!USER_ROLES.has(role)) {
        throw new TypeError(`Unsupported role in allowedRoles: ${String(role)}`);
      }
    }
    requireHandler(handler);

    const permittedRoles = new Set(allowedRoles);
    return requireUser(async (context) => {
      if (!permittedRoles.has(context.user.role)) {
        throw new DomainError('FORBIDDEN', AUTHORIZATION_ERROR_MESSAGE);
      }
      return handler(context);
    });
  }

  return { requireUser, requireRole, withOptionalUser };
}
