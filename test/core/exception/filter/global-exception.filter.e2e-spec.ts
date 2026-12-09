/**
 * @file global-exception.filter.e2e-spec.ts
 * @description Verifies the global HTTP error contract and refusal evidence through production bootstrap.
 */

import { HttpException, HttpStatus, InternalServerErrorException, ServiceUnavailableException } from '@nestjs/common';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { randomUUID } from 'node:crypto';
import { TOKEN_CACHE_HEALTH_PORT, type ICacheHealthPort } from 'src/core/cache';
import { PATH_HEALTH_READY, PATH_HEALTH_STATUS } from 'src/core/config';
import { TOKEN_DATABASE_CLIENT, TOKEN_DATABASE_HEALTH_PORT, type IDatabaseHealthPort } from 'src/core/database';
import { AuditAction, TOKEN_AUDIT_PORT, type IAuditPort } from 'src/core/observability/audit';
import { TOKEN_ERROR_REPORTER_PORT, type IErrorReporterPort } from 'src/core/observability/error-reporter';
import { Permission, PrincipalType } from 'src/shared/domain/principal';
import {
    AccessDeniedException,
    DependencyUnavailableException,
    DependencyUnavailableMessage,
    InvalidInputException,
    RateLimitedException,
    RateLimitedMessage,
    ResourceConflictException,
    ResourceNotFoundException,
    ResourceNotFoundMessage,
    SystemException,
    SystemMessage,
    TerminalJobException,
} from 'src/shared/exception';
import request, { type Response } from 'supertest';
import { ExceptionTriggerController } from 'test/core/exception/filter/global-exception.filter.fixture';
import { readAuditRecordsByAction } from 'test/shared/audit-query.util';
import { expectErrorDto } from 'test/shared/dto-assertion.util';
import { openAdminSession } from 'test/shared/session-token.fixture';
import { TestApp } from 'test/shared/test-app';
import { beforeEach, describe, expect, it, vi } from 'vitest';

describe('GlobalExceptionFilter', () => {
    const /**
         * Runs the globally registered production filter with a fresh app and clean data.
         */
        testApp = TestApp.registerForSuite({ extraControllers: [ExceptionTriggerController] }),
        /**
         * Route used to inject faults into the real HTTP pipeline.
         */
        faultPath = '/api/v1/health-exception-trigger';

    /**
     * HTTP client for the current scenario.
     */
    let http: ReturnType<typeof request>;

    /**
     * Captures calls at the external reporting boundary without sending telemetry.
     *
     * @returns Spy on the reporting port.
     */
    function captureErrorReports() {
        return vi
            .spyOn(testApp.get<IErrorReporterPort>(TOKEN_ERROR_REPORTER_PORT), 'report')
            .mockImplementation(() => {});
    }

    /**
     * Verifies the error envelope, exact public fields, and production OpenAPI component.
     *
     * @param response HTTP response received by Supertest.
     * @param statusText Public label for the status.
     * @param message Public error messages, when their wording belongs to the filter contract.
     * @returns Validated standard error payload.
     */
    function expectStandardError(
        response: Response,
        statusText: string,
        message?: readonly string[],
    ): ReturnType<typeof expectErrorDto> {
        const error = expectErrorDto(response.body);

        expect(Object.keys(error).sort()).toEqual(['message', 'statusCode', 'statusText']);
        expect(error.statusCode).toBe(response.status);
        expect(error.statusText).toBe(statusText);
        expect(response.headers['content-type']).toMatch(/^application\/json\b/u);
        expect(response.headers['cache-control']).toBe('no-store');

        if (message) {
            expect(error.message).toEqual(message);
        }

        return error;
    }

    beforeEach(async () => {
        http = request(await testApp.getUrl());
    });

    it('masks the router 404 and omits retry metadata', async () => {
        const response = await http.get('/api/v1/no-such-route').expect(404);

        expectStandardError(response, 'Not Found', [ResourceNotFoundMessage.DEFAULT]);
        expect(response.headers['retry-after']).toBeUndefined();
    });

    it('preserves validation messages from the production request pipeline', async () => {
        const path = '/api/v1/auth/admin/login',
            response = await http
                .post(path)
                .set('Idempotency-Key', randomUUID())
                .send({ email: 'validation@example.test', password: 42, unexpected: true })
                .expect(400);

        expect(expectStandardError(response, 'Bad Request').message).toEqual(
            expect.arrayContaining([expect.stringContaining('password'), expect.stringContaining('unexpected')]),
        );
    });

    it('normalizes the production authentication refusal before health details are available', async () => {
        const response = await http.get(PATH_HEALTH_STATUS).expect(401);

        expectStandardError(response, 'Unauthorized');
        expect(
            await readAuditRecordsByAction(
                testApp.get<NodePgDatabase>(TOKEN_DATABASE_CLIENT),
                AuditAction.ACCESS_DENIED,
            ),
        ).toEqual([]);
    });

    it('persists one authorization refusal with its verified actor and request context', async () => {
        const actorId = randomUUID(),
            token = await openAdminSession(testApp, actorId, []),
            response = await http.get(PATH_HEALTH_STATUS).auth(token, { type: 'bearer' }).expect(403),
            { message } = expectStandardError(response, 'Forbidden');

        expect(
            await readAuditRecordsByAction(
                testApp.get<NodePgDatabase>(TOKEN_DATABASE_CLIENT),
                AuditAction.ACCESS_DENIED,
            ),
        ).toEqual([
            expect.objectContaining({
                actorId,
                actorType: PrincipalType.ADMIN,
                method: 'GET',
                route: PATH_HEALTH_STATUS,
                targetId: null,
                reason: message.join(', '),
            }),
        ]);
    });

    it('keeps the original 403 when refusal evidence fails to persist and reports the write error', async () => {
        const error = new Error('Audit write error'),
            reports = captureErrorReports(),
            token = await openAdminSession(testApp, randomUUID(), []);

        vi.spyOn(testApp.get<IAuditPort>(TOKEN_AUDIT_PORT), 'record').mockRejectedValueOnce(error);

        const response = await http.get(PATH_HEALTH_STATUS).auth(token, { type: 'bearer' }).expect(403);

        expectStandardError(response, 'Forbidden');
        expect(
            await readAuditRecordsByAction(
                testApp.get<NodePgDatabase>(TOKEN_DATABASE_CLIENT),
                AuditAction.ACCESS_DENIED,
            ),
        ).toEqual([]);
        expect(reports).toHaveBeenCalledExactlyOnceWith(error, expect.any(Object));
    });

    it('keeps the original refusal evidence when the exception was already audited in the request', async () => {
        const error = new AccessDeniedException('The operation was refused.'),
            auditPort = testApp.get<IAuditPort>(TOKEN_AUDIT_PORT);

        testApp.get(ExceptionTriggerController).fail = async () => {
            await auditPort.record(
                { action: AuditAction.ACCESS_DENIED, reason: 'Original refusal evidence' },
                { markExceptionAsAudited: error },
            );

            throw error;
        };

        const response = await http.get(faultPath).expect(403);

        expectStandardError(response, 'Forbidden', [error.message]);
        expect(
            await readAuditRecordsByAction(
                testApp.get<NodePgDatabase>(TOKEN_DATABASE_CLIENT),
                AuditAction.ACCESS_DENIED,
            ),
        ).toEqual([expect.objectContaining({ reason: 'Original refusal evidence' })]);
    });

    it.each([
        {
            error: new InvalidInputException('Invalid operation input.'),
            status: 400,
            label: 'Bad Request',
            message: 'Invalid operation input.',
        },
        {
            error: new ResourceConflictException('Operation already exists.'),
            status: 409,
            label: 'Conflict',
            message: 'Operation already exists.',
        },
        {
            error: new ResourceNotFoundException('Internal resource identifier'),
            status: 404,
            label: 'Not Found',
            message: ResourceNotFoundMessage.DEFAULT,
        },
        {
            error: new HttpException('Non-standard refusal', 499),
            status: 499,
            label: 'Http Exception',
            message: 'Non-standard refusal',
        },
    ])('returns a standard response for status $status', async ({ error, status, label, message }) => {
        testApp.get(ExceptionTriggerController).fail = () => Promise.reject(error);

        const response = await http.get(faultPath).expect(status);

        expectStandardError(response, label, [message]);
    });

    it('sets Retry-After from the application rate-limit refusal', async () => {
        testApp.get(ExceptionTriggerController).fail = () => Promise.reject(new RateLimitedException(17));

        const response = await http.get(faultPath).expect(429).expect('Retry-After', '17');

        expectStandardError(response, 'Too Many Requests', [RateLimitedMessage.DEFAULT]);
    });

    it.each([
        { name: 'unexpected exception', error: new Error('Private runtime error') },
        {
            name: 'taxonomy system exception',
            error: new SystemException('Private diagnostic', {
                context: { class: 'ExceptionTriggerController', method: 'fail' },
            }),
        },
        {
            name: 'terminal job exception',
            error: new TerminalJobException('Private queue diagnostic', {
                context: { class: 'ExceptionTriggerController', method: 'fail' },
            }),
        },
        { name: 'framework server exception', error: new InternalServerErrorException('Private framework error') },
    ])('masks and reports a $name', async ({ error }) => {
        const reports = captureErrorReports();

        testApp.get(ExceptionTriggerController).fail = () => Promise.reject(error);

        const response = await http.get(faultPath).expect(500);

        expectStandardError(response, 'Internal Server Error', [SystemMessage.DEFAULT]);
        expect(reports).toHaveBeenCalledExactlyOnceWith(error, expect.any(Object));
    });

    it.each([
        { name: 'framework', error: new ServiceUnavailableException({ details: { database: 'Private status' } }) },
        { name: 'taxonomy', error: new DependencyUnavailableException('Private dependency name') },
    ])('masks a $name 503 outside the exact probe paths without reporting it', async ({ error }) => {
        const reports = captureErrorReports();

        testApp.get(ExceptionTriggerController).fail = () => Promise.reject(error);

        const response = await http.get(faultPath).expect(503);

        expectStandardError(response, 'Service Unavailable', [DependencyUnavailableMessage.DEFAULT]);
        expect(reports).not.toHaveBeenCalled();
    });

    describe('health error responses', () => {
        it('keeps the public readiness 503 bodyless even with a query string', async () => {
            vi.spyOn(testApp.get<IDatabaseHealthPort>(TOKEN_DATABASE_HEALTH_PORT), 'ping').mockRejectedValue(
                new Error('Database unavailable'),
            );

            const response = await http
                .get(PATH_HEALTH_READY)
                .query({ probe: 1 })
                .expect(503)
                .expect('Cache-Control', 'no-store');

            expect(response.text).toBe('');
        });

        it('preserves documented dependency details for an authorized health status request', async () => {
            vi.spyOn(testApp.get<ICacheHealthPort>(TOKEN_CACHE_HEALTH_PORT), 'ping').mockRejectedValue(
                new Error('Cache unavailable'),
            );

            const token = await openAdminSession(testApp, randomUUID(), [Permission.HEALTH_DETAIL_READ]),
                response = await http
                    .get(PATH_HEALTH_STATUS)
                    .query({ probe: 1 })
                    .auth(token, { type: 'bearer' })
                    .expect(HttpStatus.SERVICE_UNAVAILABLE)
                    .expect('Content-Type', /^application\/json\b/u)
                    .expect('Cache-Control', 'no-store');

            expect(response.body).toMatchObject({
                error: {
                    status: 'error',
                    error: { cache: { status: 'down' } },
                    details: { database: { status: 'up' }, cache: { status: 'down' } },
                },
            });
            expect(response.body).not.toHaveProperty('error.statusCode');
        });
    });
});
