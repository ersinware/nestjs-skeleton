/**
 * @file audit.adapter.spec.ts
 * @description Verifies audit record enrichment, write failures, and refusal completion.
 */

import { trace, TraceFlags } from '@opentelemetry/api';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { AuditAdapter } from 'src/core/observability/audit/adapter/audit.adapter';
import { isExceptionAudited, runWithAuditContext } from 'src/core/observability/audit/audit-context';
import { audit } from 'src/core/observability/audit/audit.schema';
import { defineAuditAction } from 'src/shared/domain/audit';
import { PrincipalType } from 'src/shared/domain/principal';
import { AccessDeniedException, ExceptionKind } from 'src/shared/exception';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('AuditAdapter', () => {
    /**
     * Drizzle insert values used by a single audit entry.
     */
    type WriteAuditRow = (row: typeof audit.$inferInsert) => Promise<void>;

    let /**
         * Captures the row supplied to the database.
         */
        values: Mock<WriteAuditRow>,
        /**
         * Adapter constructed with a fresh database boundary.
         */
        adapter: AuditAdapter;

    beforeEach(() => {
        values = vi.fn<WriteAuditRow>().mockResolvedValue(undefined);
        adapter = new AuditAdapter({ insert: () => ({ values }) } as unknown as NodePgDatabase);
    });

    it('appends the action with request attribution, trace correlation, and writer-owned stamps', async () => {
        const input = {
                action: defineAuditAction('PERSONAL_DATA_ACCESSED'),
                targetId: 'b24ec451-5591-4c9e-9202-f926931447ba',
                detail: { fields: ['email'] },
            } as const,
            context = {
                remoteAddress: '192.0.2.10',
                route: '/users/:id',
                method: 'GET',
                userAgent: 'test-client',
                actorId: '697f39d7-614a-4fd5-9e35-55df2cf44ee1',
                actorType: PrincipalType.ADMIN,
            } as const,
            traceId = '12345678901234567890123456789012',
            occurredAt = new Date('2026-01-15T10:00:00.000Z');

        vi.spyOn(trace, 'getActiveSpan').mockReturnValue(
            trace.wrapSpanContext({ traceId, spanId: '1234567890123456', traceFlags: TraceFlags.SAMPLED }),
        );
        vi.useFakeTimers({ toFake: ['Date'], now: occurredAt });

        try {
            await runWithAuditContext(context, () => adapter.record(input));

            expect(values).toHaveBeenCalledExactlyOnceWith({
                ...context,
                ...input,
                traceId,
                occurredAt,
                id: expect.stringMatching(
                    /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
                ) as unknown,
            });
        } finally {
            vi.useRealTimers();
        }
    });

    it('records an action without fabricating request attribution or trace data', async () => {
        const action = defineAuditAction('MAINTENANCE_COMPLETED');

        await adapter.record({ action });

        expect(values).toHaveBeenCalledExactlyOnceWith({
            action,
            traceId: null,
            occurredAt: expect.any(Date) as unknown,
            id: expect.any(String) as unknown,
        });
    });

    describe('refusal completion', () => {
        it('marks the exception only after the write completes and keeps tracking data out of the record', async () => {
            let accept!: () => void;
            values.mockReturnValue(
                new Promise<void>((resolve) => {
                    accept = resolve;
                }),
            );

            const input = { action: defineAuditAction('ACTIVATION_REFUSED'), reason: 'ACCOUNT_BANNED' } as const,
                context = { remoteAddress: '192.0.2.10', route: '/admin/activate', method: 'POST' } as const,
                error = new AccessDeniedException();

            await runWithAuditContext(context, async () => {
                const pending = adapter.record(input, { markExceptionAsAudited: error });

                await Promise.resolve();
                const markedBeforeWrite = isExceptionAudited(error);

                accept();
                await pending;

                expect(markedBeforeWrite).toBe(false);
                expect(isExceptionAudited(error)).toBe(true);
                expect(values).toHaveBeenCalledExactlyOnceWith({
                    ...context,
                    ...input,
                    traceId: null,
                    occurredAt: expect.any(Date) as unknown,
                    id: expect.any(String) as unknown,
                });
            });
        });

        it('propagates a write failure without marking the exception', async () => {
            const error = new Error('Audit insert failed.'),
                accessError = new AccessDeniedException();

            values.mockRejectedValue(error);

            await runWithAuditContext(
                { remoteAddress: '192.0.2.10', route: '/admin/activate', method: 'POST' },
                async () => {
                    await expect(
                        adapter.record(
                            { action: defineAuditAction('ACTIVATION_REFUSED') },
                            { markExceptionAsAudited: accessError },
                        ),
                    ).rejects.toBe(error);
                    expect(isExceptionAudited(accessError)).toBe(false);
                },
            );
        });
    });

    it('translates a connection failure and preserves its cause', async () => {
        const error = Object.assign(new Error('Connection refused.'), { code: 'ECONNREFUSED' });
        values.mockRejectedValue(error);

        await expect(adapter.record({ action: defineAuditAction('MAINTENANCE_COMPLETED') })).rejects.toMatchObject({
            kind: ExceptionKind.DEPENDENCY_UNAVAILABLE,
            cause: error,
        });
    });
});
