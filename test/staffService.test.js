import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DomainError } from '../src/domain/errors.js';
import { createMemoryRepository } from '../src/repositories/memory.js';
import { createStaffService } from '../src/services/staffService.js';

describe('Staff service', () => {
  let repository;
  let staffService;

  beforeEach(() => {
    repository = createMemoryRepository();
    staffService = createStaffService({ repository });
  });
  it('assigns an active Staff member created by the Organizer to their own event', async () => {
    const organizer = await createOrganizer('assignment-owner');

    const staff = await repository.createUser({
      id: 'assignment-staff',
      name: 'Casey Staff',
      email: 'assignment-staff@example.test',
      passwordHash: 'staff-password-hash',
      role: 'staff',
      createdByOrganizerId: organizer.id,
      status: 'active',
    });

    await repository.insertEvent({
      id: 'assignment-event',
      organizerId: organizer.id,
      title: 'Assignment Test Event',
      city: 'Lagos',
      venue: 'Test Venue',
      startsAt: '2027-01-15T18:00:00.000Z',
      status: 'published',
    });

    const result = await staffService.assignStaffToEvent(
      organizer.id,
      staff.id,
      'assignment-event',
    );

    assert.deepEqual(result, {
      staffUserId: staff.id,
      eventId: 'assignment-event',
      assignedAt: result.assignedAt,
    });
    assert.ok(Number.isFinite(Date.parse(result.assignedAt)));
    assert.equal(
      await repository.isStaffAssignedToEvent(staff.id, 'assignment-event'),
      true,
    );
  });

  it('rejects assignment of Staff created by another Organizer', async () => {
    const organizer = await createOrganizer('assignment-owner-one');
    const otherOrganizer = await createOrganizer('assignment-owner-two');

    const staff = await repository.createUser({
      id: 'other-organizer-staff',
      name: 'Other Staff',
      email: 'other-staff@example.test',
      passwordHash: 'staff-password-hash',
      role: 'staff',
      createdByOrganizerId: otherOrganizer.id,
      status: 'active',
    });

    await repository.insertEvent({
      id: 'assignment-owner-event',
      organizerId: organizer.id,
      title: 'Owner Event',
      city: 'Lagos',
      venue: 'Test Venue',
      startsAt: '2027-01-15T18:00:00.000Z',
      status: 'published',
    });

    await assert.rejects(
      staffService.assignStaffToEvent(
        organizer.id,
        staff.id,
        'assignment-owner-event',
      ),
      (error) => error instanceof DomainError && error.code === 'FORBIDDEN',
    );
  });

  it('rejects assignment of pending Staff', async () => {
    const organizer = await createOrganizer('assignment-pending-owner');

    const staff = await repository.createUser({
      id: 'assignment-pending-staff',
      name: 'Pending Staff',
      email: 'pending-staff@example.test',
      passwordHash: null,
      role: 'staff',
      createdByOrganizerId: organizer.id,
      status: 'pending',
    });

    await repository.insertEvent({
      id: 'assignment-pending-event',
      organizerId: organizer.id,
      title: 'Pending Assignment Event',
      city: 'Lagos',
      venue: 'Test Venue',
      startsAt: '2027-01-15T18:00:00.000Z',
      status: 'published',
    });

    await assert.rejects(
      staffService.assignStaffToEvent(
        organizer.id,
        staff.id,
        'assignment-pending-event',
      ),
      (error) => error instanceof DomainError && error.code === 'INVALID_STATE',
    );
  });

  it('rejects assignment to an event owned by another Organizer', async () => {
    const organizer = await createOrganizer('assignment-event-owner');
    const otherOrganizer = await createOrganizer('assignment-event-other-owner');

    const staff = await repository.createUser({
      id: 'assignment-event-staff',
      name: 'Event Staff',
      email: 'event-staff@example.test',
      passwordHash: 'staff-password-hash',
      role: 'staff',
      createdByOrganizerId: organizer.id,
      status: 'active',
    });

    await repository.insertEvent({
      id: 'assignment-other-event',
      organizerId: otherOrganizer.id,
      title: 'Other Organizer Event',
      city: 'Lagos',
      venue: 'Test Venue',
      startsAt: '2027-01-15T18:00:00.000Z',
      status: 'published',
    });

    await assert.rejects(
      staffService.assignStaffToEvent(
        organizer.id,
        staff.id,
        'assignment-other-event',
      ),
      (error) => error instanceof DomainError && error.code === 'FORBIDDEN',
    );
  });

  it('rejects assigning the same Staff member to the same event twice', async () => {
    const organizer = await createOrganizer('assignment-duplicate-owner');

    const staff = await repository.createUser({
      id: 'assignment-duplicate-staff',
      name: 'Duplicate Staff',
      email: 'duplicate-assignment@example.test',
      passwordHash: 'staff-password-hash',
      role: 'staff',
      createdByOrganizerId: organizer.id,
      status: 'active',
    });

    await repository.insertEvent({
      id: 'assignment-duplicate-event',
      organizerId: organizer.id,
      title: 'Duplicate Assignment Event',
      city: 'Lagos',
      venue: 'Test Venue',
      startsAt: '2027-01-15T18:00:00.000Z',
      status: 'published',
    });

    await staffService.assignStaffToEvent(
      organizer.id,
      staff.id,
      'assignment-duplicate-event',
    );

    await assert.rejects(
      staffService.assignStaffToEvent(
        organizer.id,
        staff.id,
        'assignment-duplicate-event',
      ),
      (error) => error instanceof DomainError && error.code === 'ASSIGNMENT_EXISTS',
    );
  });


  async function createOrganizer(id, overrides = {}) {
    return repository.createUser({
      id,
      name: id,
      email: `${id}@example.test`,
      passwordHash: 'organizer-password-hash',
      role: 'organizer',
      createdByOrganizerId: null,
      status: 'active',
      ...overrides,
    });
  }
  it('renews an invitation for an existing pending Staff member', async () => {
    const organizer = await createOrganizer('renewal-owner');

    const created = await staffService.createStaff(organizer.id, {
      name: 'QR Test Staff',
      email: 'qr-renewal@example.test',
    });

    const renewed = await staffService.renewStaffInvitation(
      organizer.id,
      created.staff.id,
    );

    const oldHash = createHash('sha256')
      .update(created.invitationToken)
      .digest('hex');

    const newHash = createHash('sha256')
      .update(renewed.invitationToken)
      .digest('hex');

    const oldInvitation = await repository.findStaffInvitationByTokenHash(oldHash);
    const newInvitation = await repository.findStaffInvitationByTokenHash(newHash);

    assert.equal(renewed.staff.id, created.staff.id);
    assert.equal(renewed.staff.email, created.staff.email);
    assert.notEqual(renewed.invitationToken, created.invitationToken);
    assert.equal(oldInvitation, undefined);
    assert.ok(newInvitation);
    assert.equal(newInvitation.usedAt, null);
    assert.equal(newInvitation.staffUserId, created.staff.id);
    assert.equal('tokenHash' in renewed.staff, false);
  });

  it('rejects renewal by another Organizer', async () => {
    const owner = await createOrganizer('renewal-original-owner');
    const otherOrganizer = await createOrganizer('renewal-other-owner');

    const created = await staffService.createStaff(owner.id, {
      name: 'Protected Staff',
      email: 'protected-staff@example.test',
    });

    await assert.rejects(
      staffService.renewStaffInvitation(otherOrganizer.id, created.staff.id),
      (error) => error instanceof DomainError && error.code === 'FORBIDDEN',
    );
  });

  it('rejects renewal for an already active Staff member', async () => {
    const organizer = await createOrganizer('renewal-active-owner');

    const staff = await repository.createUser({
      id: 'renewal-active-staff',
      name: 'Active Staff',
      email: 'active-staff@example.test',
      passwordHash: 'staff-password-hash',
      role: 'staff',
      createdByOrganizerId: organizer.id,
      status: 'active',
    });

    await assert.rejects(
      staffService.renewStaffInvitation(organizer.id, staff.id),
      (error) => error instanceof DomainError && error.code === 'INVALID_STATE',
    );
  });

  it('creates pending Staff for an active Organizer and returns a raw token once', async () => {
    const organizer = await createOrganizer('staff-service-owner');
    const result = await staffService.createStaff(organizer.id, {
      name: '  Casey Staff  ',
      email: '  CASEY@Example.Test ',
      role: 'organizer',
      createdByOrganizerId: 'untrusted-owner',
      passwordHash: 'untrusted-password-hash',
    });

    const storedStaff = await repository.findUserById(result.staff.id);
    const tokenHash = createHash('sha256')
      .update(result.invitationToken)
      .digest('hex');
    const storedInvitation = await repository.findStaffInvitationByTokenHash(tokenHash);

    assert.equal(result.staff.name, 'Casey Staff');
    assert.equal(result.staff.email, 'casey@example.test');
    assert.equal(result.staff.role, 'staff');
    assert.equal(result.staff.status, 'pending');
    assert.equal(storedStaff.passwordHash, null);
    assert.equal(storedStaff.createdByOrganizerId, organizer.id);
    assert.equal(storedStaff.role, 'staff');
    assert.equal(storedStaff.status, 'pending');

    assert.match(result.invitationToken, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(storedInvitation.tokenHash, tokenHash);
    assert.equal(storedInvitation.usedAt, null);
    assert.equal('token' in storedInvitation, false);
    assert.equal('passwordHash' in result.staff, false);
    assert.equal('tokenHash' in result.staff, false);
    assert.equal(
      await repository.findStaffInvitationByTokenHash(result.invitationToken),
      undefined,
    );
    assert.equal(
      Date.parse(result.expiresAt) - Date.parse(storedInvitation.createdAt),
      24 * 60 * 60 * 1000,
    );
    assert.deepEqual(Object.keys(result).sort(), [
      'expiresAt',
      'invitationToken',
      'staff',
    ]);
    assert.deepEqual(Object.keys(result.staff).sort(), [
      'createdAt',
      'email',
      'id',
      'name',
      'role',
      'status',
    ]);
  });

  it('rejects a missing Organizer account', async () => {
    await assert.rejects(
      staffService.createStaff('missing-organizer', {
        name: 'Casey Staff',
        email: 'casey@example.test',
      }),
      (error) => error instanceof DomainError && error.code === 'UNAUTHENTICATED',
    );
  });

  it('rejects an active non-Organizer account', async () => {
    const attendee = await repository.createUser({
      id: 'staff-service-attendee',
      name: 'Attendee',
      email: 'attendee@example.test',
      passwordHash: 'attendee-password-hash',
      role: 'attendee',
      status: 'active',
    });

    await assert.rejects(
      staffService.createStaff(attendee.id, {
        name: 'Casey Staff',
        email: 'casey@example.test',
      }),
      (error) => error instanceof DomainError && error.code === 'FORBIDDEN',
    );
  });

  it('rejects a disabled Organizer', async () => {
    const organizer = await createOrganizer('disabled-staff-owner', {
      status: 'disabled',
    });

    await assert.rejects(
      staffService.createStaff(organizer.id, {
        name: 'Casey Staff',
        email: 'casey@example.test',
      }),
      (error) => error instanceof DomainError && error.code === 'FORBIDDEN',
    );
  });

  it('rejects invalid Staff names and emails without creating accounts', async () => {
    const organizer = await createOrganizer('invalid-staff-owner');

    for (const input of [
      { name: ' ', email: 'casey@example.test' },
      { name: 'x'.repeat(101), email: 'casey@example.test' },
      { name: 'Casey Staff', email: 'not-an-email' },
      { name: 'Casey Staff', email: `a${'x'.repeat(250)}@example.test` },
      null,
    ]) {
      await assert.rejects(
        staffService.createStaff(organizer.id, input),
        (error) => error instanceof DomainError && error.code === 'VALIDATION',
      );
    }

    assert.equal(await repository.findUserByEmail('casey@example.test'), undefined);
  });

  it('passes duplicate-email domain errors through from the repository', async () => {
    const organizer = await createOrganizer('duplicate-staff-owner');
    await staffService.createStaff(organizer.id, {
      name: 'First Staff',
      email: 'duplicate@example.test',
    });

    await assert.rejects(
      staffService.createStaff(organizer.id, {
        name: 'Second Staff',
        email: ' DUPLICATE@EXAMPLE.TEST ',
      }),
      (error) => error instanceof DomainError && error.code === 'EMAIL_TAKEN',
    );
  });

  it('does not return success when the atomic repository operation fails', async () => {
    const organizer = await createOrganizer('repository-failure-owner');
    const repositoryError = new DomainError(
      'INVITATION_TOKEN_TAKEN',
      'Invitation token hash is already in use',
    );
    const failingService = createStaffService({
      repository: {
        findUserById: async (id) => repository.findUserById(id),
        createStaffWithInvitation: async () => {
          throw repositoryError;
        },
      },
    });

    await assert.rejects(
      failingService.createStaff(organizer.id, {
        name: 'Casey Staff',
        email: 'casey@example.test',
      }),
      (error) => error === repositoryError,
    );
  });

  it('lists only the requesting active Organizer Staff summaries', async () => {
    const firstOrganizer = await createOrganizer('first-staff-owner');
    const secondOrganizer = await createOrganizer('second-staff-owner');
    const firstCreated = await staffService.createStaff(firstOrganizer.id, {
      name: 'First Staff',
      email: 'first-staff@example.test',
    });
    const secondCreated = await staffService.createStaff(secondOrganizer.id, {
      name: 'Second Staff',
      email: 'second-staff@example.test',
    });

    const firstList = await staffService.listStaff(firstOrganizer.id);
    const secondList = await staffService.listStaff(secondOrganizer.id);

    assert.deepEqual(firstList.map((staff) => staff.id), [firstCreated.staff.id]);
    assert.deepEqual(secondList.map((staff) => staff.id), [secondCreated.staff.id]);
    for (const staff of [...firstList, ...secondList]) {
      assert.equal('passwordHash' in staff, false);
      assert.equal('tokenHash' in staff, false);
    }
  });

  it('rejects listing Staff for missing, non-Organizer, or disabled accounts', async () => {
    const attendee = await repository.createUser({
      id: 'list-staff-attendee',
      name: 'Attendee',
      email: 'list-attendee@example.test',
      passwordHash: 'attendee-password-hash',
      role: 'attendee',
      status: 'active',
    });
    const disabledOrganizer = await createOrganizer('list-disabled-owner', {
      status: 'disabled',
    });

    for (const organizerId of [
      'missing-list-owner',
      attendee.id,
      disabledOrganizer.id,
    ]) {
      await assert.rejects(
        staffService.listStaff(organizerId),
        (error) => error instanceof DomainError,
      );
    }
  });
});
