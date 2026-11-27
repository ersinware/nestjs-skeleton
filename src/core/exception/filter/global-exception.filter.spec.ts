/**
 * @file global-exception.filter.spec.ts
 * @description Verifies the exception filter's reply, reporting, and refusal audit decisions.
 */

import { HttpException, HttpStatus, type ArgumentsHost } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { ExecutionContextHost } from '@nestjs/core/helpers/execution-context-host';
import { GLOBAL_PREFIX, PATH_HEALTH_READY, PATH_HEALTH_STATUS, ROUTE_HEALTH, ROUTE_HEALTH_LIVE } from 'src/core/config';
import { ErrorDefaultDto } from 'src/core/exception/dto/error-default.dto';
import { GlobalExceptionFilter } from 'src/core/exception/filter/global-exception.filter';
import * as audit from 'src/core/observability/audit';
import type { IErrorReporterPort } from 'src/core/observability/error-reporter';
import { ACCESS_TOKEN_TYPE, type AccessTokenPayload } from 'src/core/security/auth';
import { defineAuditAction } from 'src/shared/domain/audit';
import { PrincipalType } from 'src/shared/domain/principal';
import {
    AccessDeniedException,
    DependencyUnavailableException,
    DependencyUnavailableMessage,
    ExceptionKind,
    InvalidInputException,
    RateLimitedException,
    ResourceConflictException,
    ResourceNotFoundException,
    ResourceNotFoundMessage,
    SystemException,
    SystemMessage,
    TerminalJobException,
    UnauthenticatedException,
} from 'src/shared/exception';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('GlobalExceptionFilter', () => {
    /**
     * HTTP adapter operations whose arguments form the filter's response contract.
     */
    type ReplyAdapter = Pick<HttpAdapterHost['httpAdapter'], 'reply' | 'setHeader'>;

    /**
     * Error-report attribution used for failures handled at this boundary.
     */
    const reportContext = { class: GlobalExceptionFilter.name, method: 'catch' } as const;

    let /**
         * Captures the HTTP status and body sent to the client.
         */
        reply: Mock<ReplyAdapter['reply']>,
        /**
         * Captures response headers set by the filter.
         */
        setHeader: Mock<ReplyAdapter['setHeader']>,
        /**
         * Captures failures sent to the error reporter.
         */
        report: Mock<IErrorReporterPort['report']>,
        /**
         * Captures refusal audit records written by the filter.
         */
        record: Mock<audit.IAuditPort['record']>,
        /**
         * HTTP response object supplied through the Nest arguments host.
         */
        response: object,
        /**
         * Filter instance created for each test.
         */
        filter: GlobalExceptionFilter;

    /**
     * Supplies the request and response the filter reads from Nest.
     *
     * @param request.url Request path including any query string.
     * @param request.accessTokenPayload Verified principal when authentication has completed.
     * @returns The HTTP arguments host for the request.
     */
    function createHost(
        request: { readonly url?: string; readonly accessTokenPayload?: AccessTokenPayload } = { url: '/api/v1/users' },
    ): ArgumentsHost {
        return new ExecutionContextHost([request, response]);
    }

    /**
     * Builds the expected adapter arguments for one standard error response.
     *
     * @param statusCode HTTP status on the wire and in the error body.
     * @param statusText Status label exposed to clients.
     * @param message Expected client-facing messages.
     * @returns The response, error envelope, and HTTP status passed to the adapter.
     */
    function buildExpectedReply(
        statusCode: number,
        statusText: string,
        message: readonly string[],
    ): readonly [object, { readonly error: ErrorDefaultDto }, number] {
        return [
            response,
            {
                error: new ErrorDefaultDto({
                    statusCode,
                    statusText,
                    message,
                }),
            },
            statusCode,
        ];
    }

    beforeEach(() => {
        const adapterHost = new HttpAdapterHost();

        reply = vi.fn<ReplyAdapter['reply']>();
        setHeader = vi.fn<ReplyAdapter['setHeader']>();
        report = vi.fn<IErrorReporterPort['report']>();
        record = vi.fn<audit.IAuditPort['record']>().mockResolvedValue(undefined);
        response = {};

        adapterHost.httpAdapter = {
            reply,
            setHeader,
        } satisfies ReplyAdapter as unknown as HttpAdapterHost['httpAdapter'];
        filter = new GlobalExceptionFilter(adapterHost, { report }, { record });
    });

    describe('health endpoint failures', () => {
        it.each([PATH_HEALTH_READY, `${PATH_HEALTH_READY}?check=1`])(
            'sends a bodyless framework 503 for %s',
            async (url) => {
                await filter.catch(
                    new HttpException('Redis is down.', HttpStatus.SERVICE_UNAVAILABLE),
                    createHost({ url }),
                );

                expect(reply).toHaveBeenCalledExactlyOnceWith(response, undefined, HttpStatus.SERVICE_UNAVAILABLE);
                expect(record).not.toHaveBeenCalled();
                expect(report).not.toHaveBeenCalled();
                expect(setHeader).not.toHaveBeenCalled();
            },
        );

        it.each([PATH_HEALTH_STATUS, `${PATH_HEALTH_STATUS}?check=1`])(
            'preserves framework 503 diagnostics for %s',
            async (url) => {
                const indicators = { status: 'error', details: { redis: { status: 'down' } } } as const;

                await filter.catch(new HttpException(indicators, HttpStatus.SERVICE_UNAVAILABLE), createHost({ url }));

                expect(reply).toHaveBeenCalledExactlyOnceWith(
                    response,
                    { error: indicators },
                    HttpStatus.SERVICE_UNAVAILABLE,
                );
                expect(record).not.toHaveBeenCalled();
                expect(report).not.toHaveBeenCalled();
                expect(setHeader).not.toHaveBeenCalled();
            },
        );

        it.each([
            { url: '/api/v1/users' },
            { url: `/${GLOBAL_PREFIX}/${ROUTE_HEALTH}/${ROUTE_HEALTH_LIVE}` },
            { url: `${PATH_HEALTH_STATUS}/history` },
            { url: `${PATH_HEALTH_READY}-details` },
            { url: `/api/v1/users?next=${PATH_HEALTH_STATUS}` },
            {},
        ])('masks a framework 503 outside the two exact paths (%j)', async (request) => {
            await filter.catch(
                new HttpException({ message: 'Redis is down.' }, HttpStatus.SERVICE_UNAVAILABLE),
                createHost(request),
            );

            expect(reply.mock.calls).toStrictEqual([
                buildExpectedReply(HttpStatus.SERVICE_UNAVAILABLE, 'Service Unavailable', [
                    DependencyUnavailableMessage.DEFAULT,
                ]),
            ]);
            expect(record).not.toHaveBeenCalled();
            expect(report).not.toHaveBeenCalled();
            expect(setHeader).not.toHaveBeenCalled();
        });

        it.each([PATH_HEALTH_READY, PATH_HEALTH_STATUS])('normalizes a framework 400 on %s', async (url) => {
            await filter.catch(new HttpException('Invalid request.', HttpStatus.BAD_REQUEST), createHost({ url }));

            expect(reply.mock.calls).toStrictEqual([
                buildExpectedReply(HttpStatus.BAD_REQUEST, 'Bad Request', ['Invalid request.']),
            ]);
        });

        it.each([PATH_HEALTH_READY, PATH_HEALTH_STATUS])('masks a taxonomy 503 on %s', async (url) => {
            await filter.catch(new DependencyUnavailableException('Redis is down.'), createHost({ url }));

            expect(reply.mock.calls).toStrictEqual([
                buildExpectedReply(HttpStatus.SERVICE_UNAVAILABLE, 'Service Unavailable', [
                    DependencyUnavailableMessage.DEFAULT,
                ]),
            ]);
            expect(record).not.toHaveBeenCalled();
            expect(report).not.toHaveBeenCalled();
        });
    });

    describe('taxonomy failures', () => {
        it.each([
            { Exception: InvalidInputException, statusCode: HttpStatus.BAD_REQUEST, statusText: 'Bad Request' },
            { Exception: UnauthenticatedException, statusCode: HttpStatus.UNAUTHORIZED, statusText: 'Unauthorized' },
            { Exception: ResourceConflictException, statusCode: HttpStatus.CONFLICT, statusText: 'Conflict' },
            {
                Exception: ResourceNotFoundException,
                statusCode: HttpStatus.NOT_FOUND,
                statusText: 'Not Found',
                defaultMessage: ResourceNotFoundMessage.DEFAULT,
            },
            {
                Exception: DependencyUnavailableException,
                statusCode: HttpStatus.SERVICE_UNAVAILABLE,
                statusText: 'Service Unavailable',
                defaultMessage: DependencyUnavailableMessage.DEFAULT,
            },
        ])(
            'replies to $Exception.name without reporting or auditing it',
            async ({ Exception, statusCode, statusText, defaultMessage }) => {
                await filter.catch(
                    new Exception('Request could not be completed.', {
                        context: { class: 'ExampleHandler', method: 'execute' },
                    }),
                    createHost(),
                );

                expect(reply.mock.calls).toStrictEqual([
                    buildExpectedReply(statusCode, statusText, [defaultMessage ?? 'Request could not be completed.']),
                ]);
                expect(record).not.toHaveBeenCalled();
                expect(report).not.toHaveBeenCalled();
                expect(setHeader).not.toHaveBeenCalled();
            },
        );

        it.each([{ Exception: SystemException }, { Exception: TerminalJobException }])(
            'masks $Exception.name and reports the original exception',
            async ({ Exception }) => {
                const exception = new Exception('Internal job state is inconsistent.', {
                    cause: new Error('Storage write failed.'),
                    context: { class: 'ExampleHandler', method: 'execute' },
                });

                await filter.catch(exception, createHost());

                expect(reply.mock.calls).toStrictEqual([
                    buildExpectedReply(HttpStatus.INTERNAL_SERVER_ERROR, 'Internal Server Error', [
                        SystemMessage.DEFAULT,
                    ]),
                ]);
                expect(report).toHaveBeenCalledExactlyOnceWith(exception, reportContext);
                expect(report.mock.calls[0]?.[0]).toBe(exception);
                expect(record).not.toHaveBeenCalled();
                expect(setHeader).not.toHaveBeenCalled();
            },
        );
    });

    describe('rate-limit replies', () => {
        it.each([
            {
                label: 'a rate-limit exception',
                createException: (delay: number) => new RateLimitedException(delay, 'Request budget exhausted.'),
            },
            {
                label: 'a structurally equivalent refusal',
                createException: (delay: number) => ({
                    kind: ExceptionKind.RATE_LIMITED,
                    message: 'Request budget exhausted.',
                    retryAfterSeconds: delay,
                }),
            },
        ])('sets Retry-After before replying to $label', async ({ createException }) => {
            await filter.catch(createException(12), createHost());

            expect(setHeader).toHaveBeenCalledExactlyOnceWith(response, 'Retry-After', '12');
            expect(setHeader).toHaveBeenCalledBefore(reply);
            expect(reply.mock.calls).toStrictEqual([
                buildExpectedReply(HttpStatus.TOO_MANY_REQUESTS, 'Too Many Requests', ['Request budget exhausted.']),
            ]);
            expect(record).not.toHaveBeenCalled();
            expect(report).not.toHaveBeenCalled();
        });

        it.each([
            ['missing', {}],
            ['a string', { retryAfterSeconds: '12' }],
            ['zero', { retryAfterSeconds: 0 }],
            ['negative', { retryAfterSeconds: -1 }],
            ['fractional', { retryAfterSeconds: 1.5 }],
            ['infinite', { retryAfterSeconds: Infinity }],
            ['outside the safe integer range', { retryAfterSeconds: Number.MAX_SAFE_INTEGER + 1 }],
        ] as const)('omits Retry-After when the retry delay is %s', async (_, metadata) => {
            await filter.catch(
                { kind: ExceptionKind.RATE_LIMITED, message: 'Request budget exhausted.', ...metadata },
                createHost(),
            );

            expect(setHeader).not.toHaveBeenCalled();
            expect(reply.mock.calls).toStrictEqual([
                buildExpectedReply(HttpStatus.TOO_MANY_REQUESTS, 'Too Many Requests', ['Request budget exhausted.']),
            ]);
        });

        it('preserves a framework 429 without inventing a retry delay', async () => {
            await filter.catch(new HttpException('Try again later.', HttpStatus.TOO_MANY_REQUESTS), createHost());

            expect(setHeader).not.toHaveBeenCalled();
            expect(reply.mock.calls).toStrictEqual([
                buildExpectedReply(HttpStatus.TOO_MANY_REQUESTS, 'Too Many Requests', ['Try again later.']),
            ]);
            expect(record).not.toHaveBeenCalled();
            expect(report).not.toHaveBeenCalled();
        });
    });

    describe('framework failure messages', () => {
        it.each([
            ['a bare string', 'Invalid payload.', ['Invalid payload.']],
            ['an object with a single message', { message: 'Invalid payload.' }, ['Invalid payload.']],
            [
                'multiple messages',
                { message: ['First problem.', 'Second problem.'] },
                ['First problem.', 'Second problem.'],
            ],
            ['mixed message entries', { message: [1, null] }, ['1', 'null']],
            ['an object without a message', { statusCode: HttpStatus.BAD_REQUEST }, ['Http Exception']],
            ['an unsupported message type', { message: false }, ['Http Exception']],
            ['a null response', null, ['Http Exception']],
        ] as const)('normalizes %s to the standard 400 response', async (_, body, messages) => {
            // Nest accepts null at runtime even though getResponse() declares only string and object.
            await filter.catch(new HttpException(body as string | object, HttpStatus.BAD_REQUEST), createHost());

            expect(reply.mock.calls).toStrictEqual([
                buildExpectedReply(HttpStatus.BAD_REQUEST, 'Bad Request', messages),
            ]);
            expect(report).not.toHaveBeenCalled();
            expect(record).not.toHaveBeenCalled();
            expect(setHeader).not.toHaveBeenCalled();
        });

        it('masks the missing route in a framework 404', async () => {
            await filter.catch(new HttpException('Cannot GET /api/v1/users', HttpStatus.NOT_FOUND), createHost());

            expect(reply.mock.calls).toStrictEqual([
                buildExpectedReply(HttpStatus.NOT_FOUND, 'Not Found', [ResourceNotFoundMessage.DEFAULT]),
            ]);
            expect(report).not.toHaveBeenCalled();
            expect(record).not.toHaveBeenCalled();
        });

        it.each([
            [HttpStatus.INTERNAL_SERVER_ERROR, 'Internal Server Error'],
            [HttpStatus.BAD_GATEWAY, 'Bad Gateway'],
            [599, 'Http Exception'],
        ])('masks framework status %i and reports the original exception', async (statusCode, statusText) => {
            const exception = new HttpException('An upstream connection failed.', statusCode);

            await filter.catch(exception, createHost());

            expect(reply.mock.calls).toStrictEqual([
                buildExpectedReply(statusCode, statusText, [SystemMessage.DEFAULT]),
            ]);
            expect(report).toHaveBeenCalledExactlyOnceWith(exception, reportContext);
            expect(report.mock.calls[0]?.[0]).toBe(exception);
            expect(record).not.toHaveBeenCalled();
        });
    });

    describe('unrecognized failures', () => {
        it.each<readonly [string, () => unknown]>([
            ['an ordinary error', () => new Error('Internal failure.')],
            ['a string', () => 'Internal failure.'],
            ['null', () => null],
            ['undefined', () => undefined],
            ['an object with an unknown kind', () => ({ kind: 'UNKNOWN', message: 'Internal failure.' })],
            ['an object with an invalid taxonomy message', () => ({ kind: ExceptionKind.INVALID_INPUT, message: 42 })],
            ['an HTTP-shaped object', () => ({ statusCode: HttpStatus.BAD_REQUEST, message: 'Internal failure.' })],
        ])('masks and reports %s as an unexpected 500', async (_, createException) => {
            const exception = createException();

            await filter.catch(exception, createHost());

            expect(reply.mock.calls).toStrictEqual([
                buildExpectedReply(HttpStatus.INTERNAL_SERVER_ERROR, 'Internal Server Error', [SystemMessage.DEFAULT]),
            ]);
            expect(report).toHaveBeenCalledExactlyOnceWith(exception, reportContext);
            expect(report.mock.calls[0]?.[0]).toBe(exception);
            expect(record).not.toHaveBeenCalled();
            expect(setHeader).not.toHaveBeenCalled();
        });
    });

    describe('403 refusal audit', () => {
        it('waits for audit acceptance before replying and keeps business audit metadata private', async () => {
            let acceptAudit!: () => void;
            record.mockReturnValue(
                new Promise<void>((resolve) => {
                    acceptAudit = resolve;
                }),
            );

            const pending = filter.catch(
                new AccessDeniedException('Access is restricted.', {
                    audit: { action: defineAuditAction('ADMIN_ACTIVATION_FAILED'), reason: 'ACCOUNT_BANNED' },
                }),
                createHost(),
            );

            try {
                expect(record).toHaveBeenCalledExactlyOnceWith({
                    action: audit.AuditAction.ACCESS_DENIED,
                    reason: 'Access is restricted.',
                });
                expect(reply).not.toHaveBeenCalled();
            } finally {
                acceptAudit();
                await pending;
            }

            expect(reply.mock.calls).toStrictEqual([
                buildExpectedReply(HttpStatus.FORBIDDEN, 'Forbidden', ['Access is restricted.']),
            ]);
            expect(report).not.toHaveBeenCalled();
        });

        it('records one reason from all framework 403 messages without changing the client messages', async () => {
            const messages = ['Permission required.', 'Account is restricted.'] as const;

            await filter.catch(new HttpException({ message: messages }, HttpStatus.FORBIDDEN), createHost());

            expect(record).toHaveBeenCalledExactlyOnceWith({
                action: audit.AuditAction.ACCESS_DENIED,
                reason: 'Permission required., Account is restricted.',
            });
            expect(reply.mock.calls).toStrictEqual([buildExpectedReply(HttpStatus.FORBIDDEN, 'Forbidden', messages)]);
            expect(report).not.toHaveBeenCalled();
        });

        it('omits the verified principal from the refusal audit target', async () => {
            await filter.catch(
                new AccessDeniedException('Access is restricted.'),
                createHost({
                    url: '/api/v1/users',
                    accessTokenPayload: {
                        sid: 'session-1',
                        exp: 2_000_000_000,
                        sub: 'user-1',
                        principalType: PrincipalType.USER,
                        permissions: [],
                        sessionVersion: 1,
                        type: ACCESS_TOKEN_TYPE,
                    },
                }),
            );

            expect(record).toHaveBeenCalledExactlyOnceWith({
                action: audit.AuditAction.ACCESS_DENIED,
                reason: 'Access is restricted.',
            });
        });

        it('skips a duplicate record for a refusal already audited by its handler', async () => {
            const exception = new AccessDeniedException('Access is restricted.');
            vi.spyOn(audit, 'isExceptionAudited').mockImplementation((candidate) => candidate === exception);

            await filter.catch(exception, createHost());

            expect(record).not.toHaveBeenCalled();
            expect(report).not.toHaveBeenCalled();
            expect(reply.mock.calls).toStrictEqual([
                buildExpectedReply(HttpStatus.FORBIDDEN, 'Forbidden', ['Access is restricted.']),
            ]);
        });

        it('reports an unexpected audit failure and still sends the original 403 response', async () => {
            const exception = new Error('Audit insert failed.');
            record.mockRejectedValueOnce(exception);

            await filter.catch(new AccessDeniedException('Access is restricted.'), createHost());

            expect(report).toHaveBeenCalledExactlyOnceWith(exception, reportContext);
            expect(report.mock.calls[0]?.[0]).toBe(exception);
            expect(record).toHaveBeenCalledExactlyOnceWith({
                action: audit.AuditAction.ACCESS_DENIED,
                reason: 'Access is restricted.',
            });
            expect(reply.mock.calls).toStrictEqual([
                buildExpectedReply(HttpStatus.FORBIDDEN, 'Forbidden', ['Access is restricted.']),
            ]);
        });

        it('keeps an audit store outage silent and still sends the original 403 response', async () => {
            record.mockRejectedValueOnce(new DependencyUnavailableException('Audit store is unreachable.'));

            await filter.catch(new AccessDeniedException('Access is restricted.'), createHost());

            expect(report).not.toHaveBeenCalled();
            expect(record).toHaveBeenCalledExactlyOnceWith({
                action: audit.AuditAction.ACCESS_DENIED,
                reason: 'Access is restricted.',
            });
            expect(reply.mock.calls).toStrictEqual([
                buildExpectedReply(HttpStatus.FORBIDDEN, 'Forbidden', ['Access is restricted.']),
            ]);
        });
    });
});
