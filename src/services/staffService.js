import { createHash, randomBytes } from 'node:crypto';
import { DomainError } from '../domain/errors.js';
import { newId } from '../domain/ids.js';

const MAX_NAME_LENGTH = 100;
const MAX_EMAIL_LENGTH = 254;
const INVITATION_LIFETIME_MS = 24 * 60 * 60 * 1000;

function requireOrganizerId(value) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new DomainError('UNAUTHENTICATED', 'Authentication is required');
  }
  return value.trim();
}

function requireObject(input) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new DomainError('VALIDATION', 'Request body must be a JSON object');
  }
  return input;
}

function requireName(value) {
  if (typeof value !== 'string') {
    throw new DomainError('VALIDATION', 'name must be a non-empty string');
  }
  const name = value.trim();
  if (name.length === 0 || name.length > MAX_NAME_LENGTH) {
    throw new DomainError(
      'VALIDATION',
      `name must be between 1 and ${MAX_NAME_LENGTH} characters`,
    );
  }
  return name;
}

function normalizeEmail(value) {
  if (typeof value !== 'string') {
    throw new DomainError('VALIDATION', 'email must be a valid email address');
  }
  const email = value.trim().toLowerCase();
  if (
    email.length > MAX_EMAIL_LENGTH ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
  ) {
    throw new DomainError('VALIDATION', 'email must be a valid email address');
  }
  return email;
}

function toSafeStaff(staff) {
  return {
    id: staff.id,
    name: staff.name,
    email: staff.email,
    role: staff.role,
    status: staff.status,
    createdAt: staff.createdAt,
  };
}

export function createStaffService({ repository } = {}) {
  async function requireActiveOrganizer(organizerId) {
    const id = requireOrganizerId(organizerId);
    const organizer = await repository.findUserById(id);
    if (!organizer) {
      throw new DomainError('UNAUTHENTICATED', 'Authentication is required');
    }
    if (organizer.role !== 'organizer' || organizer.status !== 'active') {
      throw new DomainError('FORBIDDEN', 'Only active Organizers can manage Staff');
    }
    return organizer;
  }

  return {
    async createStaff(organizerId, input) {
      const organizer = await requireActiveOrganizer(organizerId);
      const { name, email } = requireObject(input);
      const normalizedName = requireName(name);
      const normalizedEmail = normalizeEmail(email);

      const token = randomBytes(32).toString('base64url');
      const tokenHash = createHash('sha256').update(token).digest('hex');
      const createdAt = new Date();
      const expiresAt = new Date(
        createdAt.getTime() + INVITATION_LIFETIME_MS,
      ).toISOString();
      const invitationCreatedAt = createdAt.toISOString();

      const created = await repository.createStaffWithInvitation({
        staff: {
          id: newId(),
          name: normalizedName,
          email: normalizedEmail,
          createdByOrganizerId: organizer.id,
          passwordHash: null,
          role: 'staff',
          status: 'pending',
        },
        invitation: {
          id: newId(),
          tokenHash,
          expiresAt,
          createdAt: invitationCreatedAt,
        },
      });

      return {
        staff: toSafeStaff(created.staff),
        invitationToken: token,
        expiresAt: created.invitation.expiresAt,
      };
    },

    async renewStaffInvitation(organizerId, staffUserId) {
      const organizer = await requireActiveOrganizer(organizerId);
      const staff = await repository.findUserById(staffUserId);

      if (!staff) {
        throw new DomainError('NOT_FOUND', 'Staff account was not found');
      }

      if (staff.role !== 'staff') {
        throw new DomainError('FORBIDDEN', 'The specified user is not Staff');
      }

      if (staff.createdByOrganizerId !== organizer.id) {
        throw new DomainError(
          'FORBIDDEN',
          'You can only renew invitations for Staff accounts you created',
        );
      }

      if (staff.status !== 'pending') {
        throw new DomainError(
          'INVALID_STATE',
          'Only pending Staff accounts can receive a renewed invitation',
        );
      }

      const token = randomBytes(32).toString('base64url');
      const tokenHash = createHash('sha256').update(token).digest('hex');

      const createdAt = new Date();
      const expiresAt = new Date(
        createdAt.getTime() + INVITATION_LIFETIME_MS,
      ).toISOString();

      const invitation = await repository.createStaffInvitation({
        id: newId(),
        staffUserId: staff.id,
        tokenHash,
        expiresAt,
        createdAt: createdAt.toISOString(),
      });

      return {
        staff: toSafeStaff(staff),
        invitationToken: token,
        expiresAt: invitation.expiresAt,
      };
    },


    async listStaff(organizerId) {
      const organizer = await requireActiveOrganizer(organizerId);
      const staff = await repository.listStaffByCreator(organizer.id);
      return staff.map(toSafeStaff);
    },
    async assignStaffToEvent(organizerId, staffUserId, eventId) {
      const organizer = await requireActiveOrganizer(organizerId);

      const staff = await repository.findUserById(staffUserId);
      if (!staff) {
        throw new DomainError('NOT_FOUND', 'Staff account was not found');
      }
      if (staff.role !== 'staff') {
        throw new DomainError('FORBIDDEN', 'The specified user is not Staff');
      }
      if (staff.status !== 'active') {
        throw new DomainError('INVALID_STATE', 'Staff account must be active before assignment');
      }
      if (staff.createdByOrganizerId !== organizer.id) {
        throw new DomainError('FORBIDDEN', 'You can only assign Staff accounts you created');
      }

      const event = await repository.findEvent(eventId);
      if (!event) {
        throw new DomainError('NOT_FOUND', 'Event was not found');
      }
      if (event.organizerId !== organizer.id) {
        throw new DomainError('FORBIDDEN', 'You can only assign Staff to your own events');
      }

      return repository.assignStaffToEvent({
        staffUserId: staff.id,
        eventId: event.id,
        assignedAt: new Date().toISOString(),
      });
    },

  };
}
