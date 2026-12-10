import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { openApiDocument } from '../src/http/openapi.js';
import { Router } from '../src/http/router.js';
import { registerApiRoutes } from '../src/http/routes.js';
import { createAuthGuards } from '../src/http/guards.js';
import { createMemoryRepository } from '../src/repositories/memory.js';

describe('OpenAPI document', () => {
  const router = registerApiRoutes(new Router(), {
    authService: {},
    authGuards: createAuthGuards({
      repository: createMemoryRepository(),
      tokenSecret: 'test-only-access-token-secret',
    }),
    eventService: {},
    bookingService: {},
    staffService: {},
    waitlistService: {},
  });
  router.get('/health', () => {});

  const operations = Object.entries(openApiDocument.paths).flatMap(([path, methods]) =>
    Object.keys(methods).map((method) => ({ method: method.toUpperCase(), path })),
  );

  it('documents only routes that exist', () => {
    for (const { method, path } of operations) {
      const concrete = path.replace(/\{[^}]+\}/g, 'example');
      assert.ok(router.match(method, concrete), `${method} ${path} is documented but has no route`);
    }
  });

  it('documents every API route', () => {
    const expected = [
      'GET /openapi.json',
      'GET /health',
      'POST /api/auth/register',
      'POST /api/auth/login',
      'POST /api/auth/activate',
      'POST /api/staff',
      'POST /api/staff/{staffId}/events/{eventId}',
      'POST /api/events',
      'GET /api/events',
      'GET /api/events/{id}',
      'POST /api/events/{id}/tiers',
      'POST /api/events/{id}/publish',
      'POST /api/events/{id}/unpublish',
      'POST /api/bookings',
      'GET /api/bookings/{reference}',
      'POST /api/bookings/{reference}/pay',
      'GET /api/bookings/{reference}/ticket',
      'POST /api/checkin',
      'POST /api/bookings/{reference}/cancel',
      'GET /api/bookings/{reference}/refund-preview',
      'POST /api/waitlist',
      'GET /api/waitlist/offers',
      'GET /api/waitlist/offers/{id}',
      'POST /api/waitlist/offers/{id}/accept',
    ];
    assert.deepEqual(operations.map(({ method, path }) => `${method} ${path}`).sort(), expected.sort());
  });

  it('points every $ref at a defined component', () => {
    const refs = JSON.stringify(openApiDocument).match(/#\/components\/[a-z]+\/\w+/gi) ?? [];
    for (const target of refs) {
      const [, , group, name] = target.split('/');
      assert.ok(openApiDocument.components[group]?.[name], `${target} is not defined`);
    }
  });

  it('documents Bearer authentication, endpoint roles, public access, and auth errors', () => {
    const scheme = openApiDocument.components.securitySchemes.BearerAuth;
    assert.equal(scheme.type, 'http');
    assert.equal(scheme.scheme, 'bearer');
    assert.equal(scheme.bearerFormat, 'JWT');
    assert.equal('UserId' in openApiDocument.components.securitySchemes, false);

    for (const [path, method] of [
      ['/openapi.json', 'get'],
      ['/health', 'get'],
      ['/api/auth/register', 'post'],
      ['/api/auth/login', 'post'],
      ['/api/auth/activate', 'post'],
      ['/api/events', 'get'],
    ]) {
      assert.deepEqual(openApiDocument.paths[path][method].security, []);
    }

    const organizerOperations = [
      ['/api/staff', 'post'],
      ['/api/staff/{staffId}/events/{eventId}', 'post'],
      ['/api/events', 'post'],
      ['/api/events/{id}/tiers', 'post'],
      ['/api/events/{id}/publish', 'post'],
      ['/api/events/{id}/unpublish', 'post'],
    ];
    for (const [path, method] of organizerOperations) {
      const operation = openApiDocument.paths[path][method];
      assert.deepEqual(operation.security, [{ BearerAuth: [] }]);
      assert.ok(operation.responses[401]);
      assert.ok(operation.responses[403]);
    }

    const attendeeOperations = [
      ['/api/bookings', 'post'],
      ['/api/bookings/{reference}', 'get'],
      ['/api/bookings/{reference}/pay', 'post'],
      ['/api/bookings/{reference}/cancel', 'post'],
      ['/api/bookings/{reference}/refund-preview', 'get'],
      ['/api/waitlist', 'post'],
      ['/api/waitlist/offers', 'get'],
      ['/api/waitlist/offers/{id}', 'get'],
      ['/api/waitlist/offers/{id}/accept', 'post'],
    ];
    for (const [path, method] of attendeeOperations) {
      const operation = openApiDocument.paths[path][method];
      assert.deepEqual(operation.security, [{ BearerAuth: [] }]);
      assert.ok(operation.responses[401]);
      assert.ok(operation.responses[403]);
    }

    const eventDetails = openApiDocument.paths['/api/events/{id}'].get;
    assert.deepEqual(eventDetails.security, [{}, { BearerAuth: [] }]);
    assert.ok(eventDetails.responses[401]);
    assert.match(eventDetails.description, /published.*public/i);
    assert.match(eventDetails.description, /own draft/i);
  });

  it('documents Staff provisioning and activation request, response, and error contracts', () => {
    const provisioning = openApiDocument.paths['/api/staff'].post;
    const activation = openApiDocument.paths['/api/auth/activate'].post;
    const assignment = openApiDocument.paths['/api/staff/{staffId}/events/{eventId}'].post;
    const schemas = openApiDocument.components.schemas;
  assert.deepEqual(assignment.security, [{ BearerAuth: [] }]);
  assert.match(assignment.description, /active Staff/i);
  assert.match(assignment.description, /event they own/i);

  assert.deepEqual(
    assignment.parameters.map(({ name, in: location, required }) => ({
      name,
      in: location,
      required,
    })),
    [
      { name: 'staffId', in: 'path', required: true },
      { name: 'eventId', in: 'path', required: true },
    ],
  );

  assert.deepEqual(
    assignment.responses[201].content['application/json'].schema,
    { $ref: '#/components/schemas/StaffEventAssignment' },
  );

  assert.deepEqual(schemas.StaffEventAssignment.required, [
    'staffUserId',
    'eventId',
    'assignedAt',
  ]);

    assert.deepEqual(provisioning.security, [{ BearerAuth: [] }]);
    assert.match(provisioning.description, /active Organizer/i);
    assert.deepEqual(
      provisioning.requestBody.content['application/json'].schema,
      { $ref: '#/components/schemas/NewStaff' },
    );
    assert.deepEqual(schemas.NewStaff.required, ['name', 'email']);
    assert.deepEqual(Object.keys(schemas.NewStaff.properties).sort(), ['email', 'name']);
    assert.deepEqual(
      provisioning.responses[201].content['application/json'].schema,
      { $ref: '#/components/schemas/StaffProvisionResponse' },
    );
    assert.deepEqual(schemas.StaffProvisionResponse.required, [
      'staff',
      'invitationToken',
      'expiresAt',
    ]);

    assert.deepEqual(activation.security, []);
    assert.match(activation.description, /does not.*issue an access token/i);
    assert.deepEqual(
      activation.requestBody.content['application/json'].schema,
      { $ref: '#/components/schemas/ActivateStaffRequest' },
    );
    assert.deepEqual(schemas.ActivateStaffRequest.required, [
      'invitationToken',
      'password',
    ]);
    assert.deepEqual(
      activation.responses[200].content['application/json'].schema,
      { $ref: '#/components/schemas/ActivationResponse' },
    );
    assert.deepEqual(schemas.ActivationResponse.required, ['user']);
    assert.deepEqual(Object.keys(schemas.ActivationResponse.properties), ['user']);
    assert.deepEqual(schemas.ActivatedStaffUser.required, [
      'id',
      'name',
      'email',
      'role',
      'createdAt',
    ]);

    for (const [operation, expectedResponses] of [
      [provisioning, { 400: 'VALIDATION', 401: 'UNAUTHENTICATED', 403: 'FORBIDDEN', 409: 'EMAIL_TAKEN', 500: 'INTERNAL_ERROR' }],
      [activation, { 400: 'INVALID_INVITATION', 500: 'INTERNAL_ERROR' }],
      [assignment, {
        401: 'UNAUTHENTICATED',
        403: 'FORBIDDEN',
        404: 'NOT_FOUND',
        409: 'ASSIGNMENT_EXISTS',
        500: 'INTERNAL_ERROR',
      }],
    ]) {
      for (const [status, code] of Object.entries(expectedResponses)) {
        assert.ok(operation.responses[status], `Expected HTTP ${status} response`);
        assert.match(operation.responses[status].description, new RegExp(code));
      }
    }

    const documentedContracts = JSON.stringify({
      provisioning,
      activation,
      schemas: {
        NewStaff: schemas.NewStaff,
        StaffProvisionResponse: schemas.StaffProvisionResponse,
        StaffSummary: schemas.StaffSummary,
        ActivateStaffRequest: schemas.ActivateStaffRequest,
        ActivationResponse: schemas.ActivationResponse,
        ActivatedStaffUser: schemas.ActivatedStaffUser,
      },
    });
    assert.equal(documentedContracts.includes('passwordHash'), false);
    assert.equal(documentedContracts.includes('tokenHash'), false);
    assert.equal(JSON.stringify(schemas.ActivationResponse).includes('accessToken'), false);
  });
});
