import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDatabase } from '../src/db/connection.js';
import { DomainError } from '../src/domain/errors.js';
import { createMemoryRepository } from '../src/repositories/memory.js';
import { createSqliteRepository } from '../src/repositories/sqlite.js';

const USER = {
  id: 'user-1',
  name: 'Ada Lovelace',
  email: 'ada@example.test',
  passwordHash: 'scrypt$v1$test-hash',
  role: 'attendee',
  createdByOrganizerId: null,
  status: 'active',
  createdAt: '2026-12-03T17:00:00.000Z',
};

const REPOSITORIES = {
  memory: () => createMemoryRepository(),
  sqlite: () => createSqliteRepository(),
};

for (const [name, makeRepository] of Object.entries(REPOSITORIES)) {
  describe(`user persistence (${name})`, () => {
    const repository = makeRepository();
    after(() => repository.close());

    function user(id, overrides = {}) {
      return {
        ...USER,
        id,
        name: id,
        email: `${id}@example.test`,
        ...overrides,
      };
    }

    function staffProvision(id, organizerId, invitationOverrides = {}) {
      return {
        staff: {
          id,
          name: id,
          email: `${id}@example.test`,
          createdByOrganizerId: organizerId,
          passwordHash: null,
          role: 'staff',
          status: 'pending',
        },
        invitation: {
          id: `${id}-invitation`,
          tokenHash: `${id}-token-hash`,
          expiresAt: '2027-01-01T00:00:00.000Z',
          createdAt: '2026-12-04T10:00:00.000Z',
          ...invitationOverrides,
        },
      };
    }

    it('creates users and retrieves them by id and email', async () => {
      const created = await repository.createUser(USER);

      assert.deepEqual(created, USER);
      assert.deepEqual(await repository.findUserById(USER.id), USER);
      assert.deepEqual(await repository.findUserByEmail(USER.email), USER);
      assert.equal((await repository.findUserById('missing')), undefined);
      assert.equal((await repository.findUserByEmail('missing@example.test')), undefined);
    });

    it('stores passwordHash internally and returns detached user records', async () => {
      const user = await repository.findUserById(USER.id);
      assert.equal(user.passwordHash, USER.passwordHash);

      user.name = 'Changed outside the repository';
      user.passwordHash = 'changed-outside';

      assert.deepEqual(await repository.findUserById(USER.id), USER);
      assert.deepEqual(await repository.findUserByEmail(USER.email), USER);
    });

    it('rejects duplicate email addresses with EMAIL_TAKEN', async () => {
      await assert.rejects(
        repository.createUser({ ...USER, id: 'user-2' }),
        (error) => error instanceof DomainError && error.code === 'EMAIL_TAKEN',
      );
    });

    it('rejects duplicate user IDs without changing the existing user', async () => {
      const original = await repository.findUserById(USER.id);

      await assert.rejects(
        repository.createUser({ ...USER, name: 'Different User', email: 'different@example.test' }),
        (error) => error instanceof DomainError && error.code === 'USER_ID_TAKEN',
      );

      assert.deepEqual(await repository.findUserById(USER.id), original);
    });

    it('does not expose placeholder users as registered accounts', async () => {
      await repository.insertEvent({
        id: `${name}-event`,
        organizerId: `${name}-placeholder`,
        title: 'Placeholder test',
        city: 'Lagos',
        venue: '',
        startsAt: '2026-12-05T17:00:00.000Z',
        status: 'draft',
      });

      const placeholder = await repository.findUserById(`${name}-placeholder`);
      assert.equal(placeholder.passwordHash, null);
      assert.equal(placeholder.email, null);
      assert.equal(placeholder.role, null);
      assert.equal(placeholder.createdByOrganizerId, null);
      assert.equal(placeholder.status, 'active');
      assert.equal(await repository.findUserByEmail(`${name}-placeholder`), undefined);

      await assert.rejects(
        repository.createUser({
          ...USER,
          id: placeholder.id,
          email: `${name}-registered@example.test`,
        }),
        (error) => error instanceof DomainError && error.code === 'USER_ID_TAKEN',
      );
      assert.deepEqual(await repository.findUserById(placeholder.id), placeholder);
    });

    it('persists pending Staff and lists only safe Staff summaries by creator', async () => {
      await assert.rejects(
        repository.createUser(
          user('orphan-staff', {
            role: 'staff',
            createdByOrganizerId: 'missing-creator',
            status: 'pending',
          }),
        ),
        (error) => error instanceof DomainError && error.code === 'INVALID_REFERENCE',
      );
      assert.equal(await repository.findUserById('orphan-staff'), undefined);

      await repository.createUser(user('creator-one', { role: 'organizer' }));
      await repository.createUser(user('creator-two', { role: 'organizer' }));
      await repository.createUser(
        user('staff-one', {
          role: 'staff',
          createdByOrganizerId: 'creator-one',
          status: 'pending',
        }),
      );
      await repository.createUser(
        user('staff-two', {
          role: 'staff',
          createdByOrganizerId: 'creator-two',
          status: 'pending',
        }),
      );
      await repository.createUser(
        user('not-staff', {
          role: 'attendee',
          createdByOrganizerId: 'creator-one',
        }),
      );

      const staff = await repository.findUserById('staff-one');
      assert.equal(staff.createdByOrganizerId, 'creator-one');
      assert.equal(staff.status, 'pending');
      assert.deepEqual(await repository.listStaffByCreator('creator-one'), [
        {
          id: 'staff-one',
          name: 'staff-one',
          email: 'staff-one@example.test',
          role: 'staff',
          status: 'pending',
          createdAt: USER.createdAt,
        },
      ]);
      assert.equal('passwordHash' in (await repository.listStaffByCreator('creator-one'))[0], false);
      assert.deepEqual(await repository.listStaffByCreator('creator-two').then((rows) => rows.map((row) => row.id)), [
        'staff-two',
      ]);
      assert.equal((await repository.findUserById('not-staff')).createdByOrganizerId, null);
    });

    it('atomically creates a pending Staff account and returns safe summaries', async () => {
      const ownerId = `${name}-provision-owner`;
      const staffId = `${name}-provision-staff`;
      await repository.createUser(user(ownerId, { role: 'organizer' }));

      const input = staffProvision(staffId, ownerId);
      const result = await repository.createStaffWithInvitation(input);
      const storedStaff = await repository.findUserById(staffId);
      const storedInvitation = await repository.findStaffInvitationByTokenHash(
        input.invitation.tokenHash,
      );

      assert.equal(storedStaff.role, 'staff');
      assert.equal(storedStaff.status, 'pending');
      assert.equal(storedStaff.createdByOrganizerId, ownerId);
      assert.equal(storedStaff.passwordHash, null);
      assert.deepEqual(result.staff, {
        id: staffId,
        name: staffId,
        email: `${staffId}@example.test`,
        role: 'staff',
        status: 'pending',
        createdAt: storedStaff.createdAt,
      });
      assert.deepEqual(result.invitation, {
        id: input.invitation.id,
        staffUserId: staffId,
        expiresAt: input.invitation.expiresAt,
        usedAt: null,
        createdAt: input.invitation.createdAt,
      });
      assert.equal('passwordHash' in result.staff, false);
      assert.equal('tokenHash' in result.invitation, false);
      assert.equal(storedInvitation.tokenHash, input.invitation.tokenHash);
    });

    it('does not create either record when the Staff email is already taken', async () => {
      const ownerId = `${name}-email-owner`;
      const staffId = `${name}-email-conflict`;
      await repository.createUser(user(ownerId, { role: 'organizer' }));
      await repository.createUser(user(`${name}-existing-email`, {
        email: `${staffId}@example.test`,
      }));
      const input = staffProvision(staffId, ownerId);

      await assert.rejects(
        repository.createStaffWithInvitation(input),
        (error) => error instanceof DomainError && error.code === 'EMAIL_TAKEN',
      );
      assert.equal(await repository.findUserById(staffId), undefined);
      assert.equal(
        await repository.findStaffInvitationByTokenHash(input.invitation.tokenHash),
        undefined,
      );
    });

    it('does not create an invitation or invalidate existing ones when the Staff ID is taken', async () => {
      const ownerId = `${name}-id-owner`;
      const staffId = `${name}-id-conflict`;
      await repository.createUser(user(ownerId, { role: 'organizer' }));
      await repository.createUser(
        user(staffId, {
          role: 'staff',
          status: 'pending',
          passwordHash: null,
          createdByOrganizerId: ownerId,
        }),
      );
      const existingInvitation = await repository.createStaffInvitation({
        id: `${staffId}-existing-invitation`,
        staffUserId: staffId,
        tokenHash: `${staffId}-existing-hash`,
        expiresAt: '2027-01-01T00:00:00.000Z',
      });
      const input = staffProvision(staffId, ownerId, {
        id: `${staffId}-new-invitation`,
        tokenHash: `${staffId}-new-hash`,
      });

      await assert.rejects(
        repository.createStaffWithInvitation(input),
        (error) => error instanceof DomainError && error.code === 'USER_ID_TAKEN',
      );
      assert.deepEqual(
        await repository.findStaffInvitationByTokenHash(existingInvitation.tokenHash),
        existingInvitation,
      );
      assert.equal(
        await repository.findStaffInvitationByTokenHash(input.invitation.tokenHash),
        undefined,
      );
    });

    it('does not create either record when an invitation token hash is already taken', async () => {
      const ownerId = `${name}-hash-owner`;
      const staffId = `${name}-hash-conflict`;
      const priorStaffId = `${name}-hash-existing-staff`;
      await repository.createUser(user(ownerId, { role: 'organizer' }));
      await repository.createUser(
        user(priorStaffId, {
          role: 'staff',
          status: 'pending',
          passwordHash: null,
          createdByOrganizerId: ownerId,
        }),
      );
      const existingInvitation = await repository.createStaffInvitation({
        id: `${priorStaffId}-invitation`,
        staffUserId: priorStaffId,
        tokenHash: `${staffId}-taken-hash`,
        expiresAt: '2027-01-01T00:00:00.000Z',
      });
      const input = staffProvision(staffId, ownerId, {
        tokenHash: existingInvitation.tokenHash,
      });

      await assert.rejects(
        repository.createStaffWithInvitation(input),
        (error) => error instanceof DomainError && error.code === 'INVITATION_TOKEN_TAKEN',
      );
      assert.equal(await repository.findUserById(staffId), undefined);
      assert.deepEqual(
        await repository.findStaffInvitationByTokenHash(existingInvitation.tokenHash),
        existingInvitation,
      );
    });

    it('rejects missing or non-Organizer creator references without creating records', async () => {
      const attendeeId = `${name}-not-an-owner`;
      await repository.createUser(user(attendeeId));
      for (const [suffix, organizerId] of [
        ['missing', `${name}-missing-owner`],
        ['wrong-role', attendeeId],
      ]) {
        const input = staffProvision(`${name}-invalid-owner-${suffix}`, organizerId);
        await assert.rejects(
          repository.createStaffWithInvitation(input),
          (error) => error instanceof DomainError && error.code === 'INVALID_REFERENCE',
        );
        assert.equal(await repository.findUserById(input.staff.id), undefined);
        assert.equal(
          await repository.findStaffInvitationByTokenHash(input.invitation.tokenHash),
          undefined,
        );
      }
    });

    it('rejects missing or invalid invitation fields before creating the Staff account', async () => {
      const ownerId = `${name}-invalid-invitation-owner`;
      await repository.createUser(user(ownerId, { role: 'organizer' }));
      const invalidInputs = [
        ['missing id', { id: undefined }],
        ['missing token hash', { tokenHash: undefined }],
        ['empty token hash', { tokenHash: '' }],
        ['missing expiry', { expiresAt: undefined }],
        ['invalid expiry', { expiresAt: 'not-a-timestamp' }],
        ['missing creation time', { createdAt: undefined }],
      ];

      for (const [suffix, overrides] of invalidInputs) {
        const staffId = `${name}-invalid-invitation-${suffix.replaceAll(' ', '-')}`;
        const input = staffProvision(staffId, ownerId);
        const unusedTokenHash = input.invitation.tokenHash;
        Object.assign(input.invitation, overrides);
        await assert.rejects(
          repository.createStaffWithInvitation(input),
          (error) => error instanceof DomainError && error.code === 'VALIDATION',
        );
        assert.equal(await repository.findUserById(staffId), undefined);
        assert.equal(
          await repository.findStaffInvitationByTokenHash(unusedTokenHash),
          undefined,
        );
      }
    });

    it('rejects malformed Staff fields before creating either record', async () => {
      const ownerId = `${name}-invalid-staff-owner`;
      await repository.createUser(user(ownerId, { role: 'organizer' }));
      const invalidFields = [
        ['role', { role: 'organizer' }],
        ['status', { status: 'active' }],
        ['password hash', { passwordHash: 'must-not-be-set' }],
      ];

      for (const [suffix, field] of invalidFields) {
        const staffId = `${name}-invalid-staff-${suffix.replaceAll(' ', '-')}`;
        const input = staffProvision(staffId, ownerId);
        Object.assign(input.staff, field);
        await assert.rejects(
          repository.createStaffWithInvitation(input),
          (error) => error instanceof DomainError && error.code === 'VALIDATION',
        );
        assert.equal(await repository.findUserById(staffId), undefined);
        assert.equal(
          await repository.findStaffInvitationByTokenHash(input.invitation.tokenHash),
          undefined,
        );
      }
    });

    it('updates account status without changing the creator and rejects invalid or missing updates', async () => {
      await repository.createUser(user('status-owner', { role: 'organizer' }));
      await repository.createUser(
        user('status-staff', {
          role: 'staff',
          createdByOrganizerId: 'status-owner',
          status: 'pending',
        }),
      );

      const updated = await repository.updateUserStatus('status-staff', 'disabled');
      assert.equal(updated.status, 'disabled');
      assert.equal(updated.createdByOrganizerId, 'status-owner');
      assert.equal(await repository.updateUserStatus('missing-user', 'active'), undefined);
      await assert.rejects(
        repository.updateUserStatus('status-staff', 'unknown'),
        (error) => error instanceof DomainError && error.code === 'VALIDATION',
      );
      assert.equal((await repository.findUserById('status-staff')).status, 'disabled');
    });

    it('creates, replaces, finds, and invalidates outstanding invitations consistently', async () => {
      await repository.createUser(
        user('invited-staff', {
          role: 'staff',
          status: 'pending',
          passwordHash: null,
        }),
      );
      await repository.createUser(
        user('other-staff', {
          role: 'staff',
          status: 'pending',
          passwordHash: null,
        }),
      );

      const oldInvitation = await repository.createStaffInvitation({
        id: 'invite-old',
        staffUserId: 'invited-staff',
        tokenHash: 'hash-old',
        expiresAt: '2027-01-01T00:00:00.000Z',
        createdAt: '2026-12-04T10:00:00.000Z',
      });
      assert.deepEqual(oldInvitation, {
        id: 'invite-old',
        staffUserId: 'invited-staff',
        tokenHash: 'hash-old',
        expiresAt: '2027-01-01T00:00:00.000Z',
        usedAt: null,
        createdAt: '2026-12-04T10:00:00.000Z',
      });
      await assert.rejects(
        repository.createStaffInvitation({
          id: 'invite-same-hash',
          staffUserId: 'invited-staff',
          tokenHash: 'hash-old',
          expiresAt: '2028-01-01T00:00:00.000Z',
        }),
        (error) => error instanceof DomainError && error.code === 'INVITATION_TOKEN_TAKEN',
      );
      assert.deepEqual(
        await repository.findStaffInvitationByTokenHash('hash-old'),
        oldInvitation,
      );

      await repository.createStaffInvitation({
        id: 'invite-other',
        staffUserId: 'other-staff',
        tokenHash: 'hash-taken',
        expiresAt: '2027-01-01T00:00:00.000Z',
      });

      await assert.rejects(
        repository.createStaffInvitation({
          id: 'invite-failed',
          staffUserId: 'invited-staff',
          tokenHash: 'hash-taken',
          expiresAt: '2027-01-01T00:00:00.000Z',
        }),
        (error) => error instanceof DomainError && error.code === 'INVITATION_TOKEN_TAKEN',
      );
      assert.deepEqual(await repository.findStaffInvitationByTokenHash('hash-old'), oldInvitation);

      await repository.createStaffInvitation({
        id: 'invite-new',
        staffUserId: 'invited-staff',
        tokenHash: 'hash-new',
        expiresAt: '2027-01-01T00:00:00.000Z',
      });
      assert.equal(await repository.findStaffInvitationByTokenHash('hash-old'), undefined);
      assert.equal(
        (await repository.findStaffInvitationByTokenHash('hash-new')).staffUserId,
        'invited-staff',
      );
      assert.equal(await repository.invalidateOutstandingStaffInvitations('invited-staff'), 1);
      assert.equal(await repository.findStaffInvitationByTokenHash('hash-new'), undefined);
      assert.equal(await repository.invalidateOutstandingStaffInvitations('invited-staff'), 0);
    });

    it('activates a pending Staff account once and retains the used invitation', async () => {
      await repository.createUser(user('activation-owner', { role: 'organizer' }));
      await repository.createUser(
        user('activation-staff', {
          role: 'staff',
          status: 'pending',
          passwordHash: null,
          createdByOrganizerId: 'activation-owner',
        }),
      );
      const invitation = await repository.createStaffInvitation({
        id: 'activation-invite',
        staffUserId: 'activation-staff',
        tokenHash: 'activation-hash',
        expiresAt: '2026-12-04T12:00:01+00:00',
      });
      const now = '2026-12-04T12:00:00.000Z';

      const [first, second] = await Promise.all([
        repository.activateStaffFromInvitation({
          tokenHash: invitation.tokenHash,
          passwordHash: 'new-password-hash',
          now,
        }),
        repository.activateStaffFromInvitation({
          tokenHash: invitation.tokenHash,
          passwordHash: 'another-password-hash',
          now,
        }),
      ]);
      const activated = first ?? second;
      assert.ok(activated);
      assert.equal(Number(Boolean(first)) + Number(Boolean(second)), 1);
      assert.equal(activated.passwordHash, first ? 'new-password-hash' : 'another-password-hash');
      assert.equal(activated.status, 'active');
      assert.equal(activated.createdByOrganizerId, 'activation-owner');

      const usedInvitation = await repository.findStaffInvitationByTokenHash('activation-hash');
      assert.equal(usedInvitation.usedAt, now);
      assert.equal(
        await repository.activateStaffFromInvitation({
          tokenHash: invitation.tokenHash,
          passwordHash: 'third-password-hash',
          now,
        }),
        undefined,
      );
      assert.equal((await repository.findUserById('activation-staff')).passwordHash, activated.passwordHash);

      await repository.updateUserStatus('activation-staff', 'pending');
      await repository.createStaffInvitation({
        id: 'activation-replacement',
        staffUserId: 'activation-staff',
        tokenHash: 'activation-replacement-hash',
        expiresAt: '2027-01-01T00:00:00.000Z',
      });
      assert.equal(
        (await repository.findStaffInvitationByTokenHash('activation-hash')).usedAt,
        now,
      );
    });

    it('does not partially activate unknown, expired, used, ineligible, or non-Staff invitations', async () => {
      const now = '2026-12-04T12:00:00.000Z';
      assert.equal(
        await repository.activateStaffFromInvitation({
          tokenHash: 'unknown-hash',
          passwordHash: 'new-hash',
          now,
        }),
        undefined,
      );

      await repository.createUser(
        user('expired-staff', { role: 'staff', status: 'pending', passwordHash: null }),
      );
      const expired = await repository.createStaffInvitation({
        id: 'expired-invite',
        staffUserId: 'expired-staff',
        tokenHash: 'expired-hash',
        expiresAt: '2026-12-04T11:59:59.000Z',
      });
      assert.equal(
        await repository.activateStaffFromInvitation({
          tokenHash: expired.tokenHash,
          passwordHash: 'new-hash',
          now,
        }),
        undefined,
      );
      assert.equal((await repository.findUserById('expired-staff')).passwordHash, null);
      assert.equal((await repository.findStaffInvitationByTokenHash('expired-hash')).usedAt, null);

      await repository.createUser(
        user('active-staff', { role: 'staff', status: 'active', passwordHash: null }),
      );
      await repository.createStaffInvitation({
        id: 'active-invite',
        staffUserId: 'active-staff',
        tokenHash: 'active-hash',
        expiresAt: '2027-01-01T00:00:00.000Z',
      });
      assert.equal(
        await repository.activateStaffFromInvitation({
          tokenHash: 'active-hash',
          passwordHash: 'new-hash',
          now,
        }),
        undefined,
      );
      assert.equal((await repository.findUserById('active-staff')).passwordHash, null);
      assert.equal((await repository.findStaffInvitationByTokenHash('active-hash')).usedAt, null);

      await repository.createUser(user('attendee-invitee', { role: 'attendee' }));
      await repository.createStaffInvitation({
        id: 'attendee-invite',
        staffUserId: 'attendee-invitee',
        tokenHash: 'attendee-hash',
        expiresAt: '2027-01-01T00:00:00.000Z',
      });
      assert.equal(
        await repository.activateStaffFromInvitation({
          tokenHash: 'attendee-hash',
          passwordHash: 'new-hash',
          now,
        }),
        undefined,
      );
      assert.equal((await repository.findUserById('attendee-invitee')).passwordHash, USER.passwordHash);
      assert.equal((await repository.findStaffInvitationByTokenHash('attendee-hash')).usedAt, null);
    });

    it('assigns Staff to events, supports both lookup directions, and removes assignments', async () => {
      await repository.createUser(user('assignment-owner', { role: 'organizer' }));
      await repository.createUser(
        user('assigned-staff', {
          role: 'staff',
          status: 'pending',
          passwordHash: 'private-hash',
          createdByOrganizerId: 'assignment-owner',
        }),
      );
      await repository.createUser(user('assignment-attendee'));
      const event = {
        id: 'assigned-event',
        organizerId: 'assignment-owner',
        title: 'Assigned Event',
        city: 'Lagos',
        venue: '',
        startsAt: '2026-12-05T17:00:00.000Z',
        status: 'draft',
      };
      await repository.insertEvent(event);

      const assignment = await repository.assignStaffToEvent({
        staffUserId: 'assigned-staff',
        eventId: event.id,
        assignedAt: '2026-12-04T12:00:00.000Z',
      });
      assert.deepEqual(assignment, {
        staffUserId: 'assigned-staff',
        eventId: event.id,
        assignedAt: '2026-12-04T12:00:00.000Z',
      });
      assert.equal(await repository.isStaffAssignedToEvent('assigned-staff', event.id), true);
      assert.deepEqual(await repository.listEventsForStaff('assigned-staff'), [event]);
      assert.deepEqual(await repository.listStaffForEvent(event.id), [
        {
          id: 'assigned-staff',
          name: 'assigned-staff',
          email: 'assigned-staff@example.test',
          role: 'staff',
          status: 'pending',
          createdAt: USER.createdAt,
        },
      ]);
      assert.equal('passwordHash' in (await repository.listStaffForEvent(event.id))[0], false);

      await assert.rejects(
        repository.assignStaffToEvent({ staffUserId: 'assigned-staff', eventId: event.id }),
        (error) => error instanceof DomainError && error.code === 'ASSIGNMENT_EXISTS',
      );
      await assert.rejects(
        repository.assignStaffToEvent({ staffUserId: 'missing-staff', eventId: event.id }),
        (error) => error instanceof DomainError && error.code === 'INVALID_REFERENCE',
      );
      await assert.rejects(
        repository.assignStaffToEvent({ staffUserId: 'assignment-attendee', eventId: event.id }),
        (error) => error instanceof DomainError && error.code === 'INVALID_REFERENCE',
      );
      await assert.rejects(
        repository.assignStaffToEvent({ staffUserId: 'assigned-staff', eventId: 'missing-event' }),
        (error) => error instanceof DomainError && error.code === 'INVALID_REFERENCE',
      );
      assert.equal(await repository.findUserById('missing-staff'), undefined);
      assert.equal(await repository.findEvent('missing-event'), undefined);

      assert.equal(await repository.removeStaffFromEvent('assigned-staff', event.id), true);
      assert.equal(await repository.removeStaffFromEvent('assigned-staff', event.id), false);
      assert.equal(await repository.isStaffAssignedToEvent('assigned-staff', event.id), false);
      assert.deepEqual(await repository.listEventsForStaff('assigned-staff'), []);
      assert.deepEqual(await repository.listStaffForEvent(event.id), []);
    });
  });
}

describe('SQLite user migration', () => {
  const directories = [];
  after(() => {
    for (const directory of directories) rmSync(directory, { recursive: true, force: true });
  });

  it('adds password_hash to a populated legacy database and is safe to repeat', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'ticketing-user-migration-'));
    directories.push(directory);
    const path = join(directory, 'legacy.db');
    const legacy = new DatabaseSync(path);

    legacy.exec(`
      PRAGMA foreign_keys = ON;
      CREATE TABLE users (
        id TEXT PRIMARY KEY,
        name TEXT,
        email TEXT UNIQUE,
        role TEXT CHECK (role IN ('organizer', 'attendee', 'staff')),
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      );
      CREATE TABLE events (
        id TEXT PRIMARY KEY,
        organizer_id TEXT NOT NULL REFERENCES users (id),
        title TEXT NOT NULL,
        city TEXT NOT NULL,
        venue TEXT NOT NULL DEFAULT '',
        starts_at TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'draft'
      );
      CREATE TABLE ticket_tiers (
        id TEXT PRIMARY KEY,
        event_id TEXT NOT NULL REFERENCES events (id),
        name TEXT NOT NULL,
        price_cents INTEGER NOT NULL,
        capacity INTEGER NOT NULL,
        sold INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE bookings (
        id TEXT PRIMARY KEY,
        reference TEXT NOT NULL UNIQUE,
        user_id TEXT NOT NULL REFERENCES users (id),
        event_id TEXT NOT NULL REFERENCES events (id),
        tier_id TEXT NOT NULL REFERENCES ticket_tiers (id),
        quantity INTEGER NOT NULL,
        amount_cents INTEGER NOT NULL,
        status TEXT NOT NULL,
        charge_id TEXT,
        created_at TEXT NOT NULL,
        paid_at TEXT,
        cancelled_at TEXT
      );
    `);
    const insertLegacyUser = legacy.prepare(
      'INSERT INTO users (id, name, email, role) VALUES (?, ?, ?, ?)',
    );
    insertLegacyUser.run('legacy-organizer', 'Legacy Organizer', 'organizer@example.test', 'organizer');
    insertLegacyUser.run('legacy-attendee', 'Legacy Attendee', 'attendee@example.test', 'attendee');
    insertLegacyUser.run('legacy-staff', 'Legacy Staff', 'staff@example.test', 'staff');
    legacy
      .prepare(
        `INSERT INTO events (id, organizer_id, title, city, venue, starts_at, status)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run('legacy-event', 'legacy-organizer', 'Legacy Event', 'Lagos', 'Hall', '2026-12-05T17:00:00.000Z', 'published');
    legacy
      .prepare(
        `INSERT INTO ticket_tiers (id, event_id, name, price_cents, capacity, sold)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run('legacy-tier', 'legacy-event', 'General', 2500, 3, 1);
    legacy
      .prepare(
        `INSERT INTO bookings
          (id, reference, user_id, event_id, tier_id, quantity, amount_cents, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        'legacy-booking',
        'LEGACY23',
        'legacy-attendee',
        'legacy-event',
        'legacy-tier',
        1,
        2500,
        'paid',
        '2026-12-01T10:00:00.000Z',
      );
    legacy.close();

    const first = createSqliteRepository({ path });
    const migratedDatabase = openDatabase(path);
    assert.ok(
      migratedDatabase
        .prepare('PRAGMA table_info(users)')
        .all()
        .some((column) => column.name === 'password_hash'),
    );
    const migratedUsers = new Map(
      migratedDatabase
        .prepare('SELECT id, role, created_by_organizer_id, status FROM users')
        .all()
        .map((user) => [user.id, user]),
    );
    assert.equal(migratedUsers.get('legacy-organizer').role, 'organizer');
    assert.equal(migratedUsers.get('legacy-attendee').role, 'attendee');
    assert.equal(migratedUsers.get('legacy-staff').role, 'staff');
    for (const user of migratedUsers.values()) {
      assert.equal(user.status, 'active');
      assert.equal(user.created_by_organizer_id, null);
    }
    migratedDatabase.close();
    assert.equal((await first.findEvent('legacy-event')).title, 'Legacy Event');
    assert.equal((await first.findTier('legacy-tier')).sold, 1);
    assert.equal((await first.findBookingByReference('LEGACY23')).status, 'paid');
    assert.equal((await first.findUserById('legacy-attendee')).passwordHash, null);
    first.close();

    const second = createSqliteRepository({ path });
    assert.equal((await second.findEvent('legacy-event')).title, 'Legacy Event');
    assert.equal((await second.findBookingByReference('LEGACY23')).reference, 'LEGACY23');
    second.close();
  });

  it('preserves existing password hashes while adding the new user fields', () => {
    const directory = mkdtempSync(join(tmpdir(), 'ticketing-user-columns-'));
    directories.push(directory);
    const path = join(directory, 'legacy.db');
    const legacy = new DatabaseSync(path);

    legacy.exec(`
      CREATE TABLE users (
        id TEXT PRIMARY KEY,
        name TEXT,
        email TEXT UNIQUE,
        password_hash TEXT,
        role TEXT CHECK (role IN ('organizer', 'attendee', 'staff')),
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      );
    `);
    legacy
      .prepare('INSERT INTO users (id, name, email, password_hash, role) VALUES (?, ?, ?, ?, ?)')
      .run('existing-attendee', 'Existing Attendee', 'existing@example.test', 'preserve-this-hash', 'attendee');
    legacy.close();

    const repository = createSqliteRepository({ path });
    const migrated = openDatabase(path);
    const user = migrated
      .prepare('SELECT password_hash, created_by_organizer_id, status FROM users WHERE id = ?')
      .get('existing-attendee');

    assert.equal(user.password_hash, 'preserve-this-hash');
    assert.equal(user.created_by_organizer_id, null);
    assert.equal(user.status, 'active');

    migrated.close();
    repository.close();
  });

  it('rolls back schema and migration changes when schema initialization fails', () => {
    const directory = mkdtempSync(join(tmpdir(), 'ticketing-user-migration-rollback-'));
    directories.push(directory);
    const path = join(directory, 'legacy.db');
    const legacy = new DatabaseSync(path);

    legacy.exec(`
      CREATE TABLE users (
        id TEXT PRIMARY KEY,
        name TEXT,
        email TEXT UNIQUE,
        password_hash TEXT,
        role TEXT CHECK (role IN ('organizer', 'attendee', 'staff')),
        created_by_organizer_id TEXT REFERENCES users (id),
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'pending', 'disabled')),
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      );
      CREATE TABLE staff_invitations (id TEXT PRIMARY KEY);
    `);
    const usersBefore = legacy
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'")
      .get().sql;
    legacy.close();

    assert.throws(() => openDatabase(path), /no such column: staff_user_id/);

    const afterFailure = new DatabaseSync(path);
    const tables = new Set(
      afterFailure
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all()
        .map((table) => table.name),
    );
    const userColumns = afterFailure
      .prepare('PRAGMA table_info(users)')
      .all()
      .map((column) => column.name);

    assert.deepEqual(tables, new Set(['users', 'staff_invitations']));
    // Every schema and migration change was rolled back: the users table is the
    // definition it had before the attempt, and its role CHECK was not widened.
    assert.equal(
      afterFailure.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'").get().sql,
      usersBefore,
    );
    assert.doesNotMatch(usersBefore, /'admin'/);
    // All eight original columns are still present, in their original order. The
    // rollback restores the table as it was, so none of the columns the schema
    // step would have added, and none of the columns the fixture already had,
    // may go missing.
    assert.deepEqual(userColumns, [
      'id',
      'name',
      'email',
      'password_hash',
      'role',
      'created_by_organizer_id',
      'status',
      'created_at',
    ]);
    afterFailure.close();
  });
});
