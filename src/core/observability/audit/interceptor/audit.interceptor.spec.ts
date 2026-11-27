/**
 * @file audit.interceptor.spec.ts
 * @description Verifies disclosure audit selection, attribution, and ordering before result delivery.
 */

import { Reflector } from '@nestjs/core';
import { ExecutionContextHost } from '@nestjs/core/helpers/execution-context-host';
import { firstValueFrom, of, tap, throwError } from 'rxjs';
import { Audited } from 'src/core/observability/audit/decorator/audited.decorator';
import { AuditInterceptor } from 'src/core/observability/audit/interceptor/audit.interceptor';
import type { IAuditPort } from 'src/core/observability/audit/port/audit.port';
import { defineAuditAction, type AuditAction } from 'src/shared/domain/audit';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('AuditInterceptor', () => {
    /**
     * Action declared by the audited fixture handler.
     */
    const disclosure = defineAuditAction('PERSONAL_DATA_ACCESSED');

    let /**
         * Captures disclosure evidence sent to the audit port.
         */
        record: Mock<IAuditPort['record']>,
        /**
         * Interceptor constructed with a fresh audit port for each test.
         */
        interceptor: AuditInterceptor;

    beforeEach(() => {
        record = vi.fn<IAuditPort['record']>().mockResolvedValue(undefined);
        interceptor = new AuditInterceptor(new Reflector(), { record });
    });

    /**
     * Builds a Nest execution context with audit metadata on its class or handler.
     *
     * @param options.targetId Explicit route subject, if present.
     * @param options.handlerAction Audit action declared by the handler.
     * @param options.controllerAction Audit action declared by the controller.
     * @returns The Nest execution context for the fixture request.
     */
    function createHost({
        targetId,
        handlerAction,
        controllerAction,
    }: {
        readonly targetId?: string;
        readonly handlerAction?: AuditAction;
        readonly controllerAction?: AuditAction;
    } = {}): ExecutionContextHost {
        const controller = class {},
            handler = (): void => {};

        if (controllerAction !== undefined) {
            Audited(controllerAction)(controller);
        }

        if (handlerAction !== undefined) {
            Audited(handlerAction)(handler);
        }

        return new ExecutionContextHost(
            [{ params: targetId === undefined ? {} : { id: targetId } }],
            controller,
            handler,
        );
    }

    it('passes through a handler with no audit metadata without writing a record', async () => {
        const payload = { id: 'user-42' } as const;

        await expect(firstValueFrom(interceptor.intercept(createHost(), { handle: () => of(payload) }))).resolves.toBe(
            payload,
        );
        expect(record).not.toHaveBeenCalled();
    });

    it('uses the handler action ahead of the controller action and includes the explicit route target', async () => {
        const targetId = 'user-42',
            payload = { id: targetId } as const;

        await expect(
            firstValueFrom(
                interceptor.intercept(
                    createHost({
                        targetId,
                        handlerAction: disclosure,
                        controllerAction: defineAuditAction('LIST_ACCESSED'),
                    }),
                    { handle: () => of(payload) },
                ),
            ),
        ).resolves.toBe(payload);
        expect(record).toHaveBeenCalledExactlyOnceWith({ action: disclosure, targetId });
    });

    it('uses the controller action in the absence of handler metadata and omits an absent route target', async () => {
        await expect(
            firstValueFrom(
                interceptor.intercept(createHost({ controllerAction: disclosure }), { handle: () => of(null) }),
            ),
        ).resolves.toBeNull();
        expect(record).toHaveBeenCalledExactlyOnceWith({ action: disclosure });
    });

    it('withholds the handler result until the audit port accepts the record', async () => {
        let accept!: () => void;
        record.mockReturnValue(
            new Promise<void>((resolve) => {
                accept = resolve;
            }),
        );

        const payload = { id: 'user-42' } as const,
            receive = vi.fn<(value: unknown) => void>(),
            pending = firstValueFrom(
                interceptor
                    .intercept(createHost({ handlerAction: disclosure }), { handle: () => of(payload) })
                    .pipe(tap(receive)),
            );

        await Promise.resolve();
        const writesBeforeAcceptance = record.mock.calls.length,
            resultsBeforeAcceptance = receive.mock.calls.length;

        accept();

        await expect(pending).resolves.toBe(payload);
        expect(writesBeforeAcceptance).toBe(1);
        expect(resultsBeforeAcceptance).toBe(0);
    });

    it('propagates a handler error without recording a disclosure', async () => {
        const error = new Error('Handler failed.');

        await expect(
            firstValueFrom(
                interceptor.intercept(createHost({ handlerAction: disclosure }), {
                    handle: () => throwError(() => error),
                }),
            ),
        ).rejects.toBe(error);
        expect(record).not.toHaveBeenCalled();
    });

    it('propagates an audit failure without emitting the handler result', async () => {
        const error = new Error('Audit write failed.'),
            receive = vi.fn<(value: unknown) => void>();

        record.mockRejectedValue(error);

        await expect(
            firstValueFrom(
                interceptor
                    .intercept(createHost({ handlerAction: disclosure }), { handle: () => of({ id: 'user-42' }) })
                    .pipe(tap(receive)),
            ),
        ).rejects.toBe(error);
        expect(receive).not.toHaveBeenCalled();
    });
});
