/**
 * @file handler.spec.ts
 * @description Verifies when startup root provisioning writes, declines, or fails.
 */

import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { ENV, Environment } from 'src/core/config';
import type { ITransactionPort } from 'src/core/database';
import type { IAuditPort } from 'src/core/observability/audit';
import { InviteRootAdminCommandHandler } from 'src/module/admin/application/command/invite-root-admin/handler';
import type { IAdminWriterPort } from 'src/module/admin/application/command/port/admin-writer.port';
import { AdminAuditAction } from 'src/module/admin/shared/admin-audit';
import { getHoldablePermissions, Permission, PrincipalType } from 'src/shared/domain/principal';
import {
    DependencyUnavailableException,
    ResourceConflictException,
    ResourceConflictMessage,
    SystemException,
} from 'src/shared/exception';
import { uuidv7 } from 'uuidv7';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

vi.mock('node:crypto', { spy: true });
vi.mock('uuidv7', { spy: true });

describe('InviteRootAdminCommandHandler', () => {
    /**
     * Scenario-owned address supplied by the API instance configuration.
     */
    const email = 'initial-root@example.test';

    let /**
         * Transaction boundary for the account write and audit.
         */
        transaction: ITransactionPort,
        /**
         * Observes the start of the provisioning transaction.
         */
        start: Mock<ITransactionPort['start']>,
        /**
         * Captures the account being provisioned.
         */
        save: Mock<IAdminWriterPort['save']>,
        /**
         * Captures the success evidence.
         */
        record: Mock<IAuditPort['record']>;

    /**
     * Constructs the handler with scenario-local configuration.
     *
     * @param environment Environment that controls provisioning at startup
     * @returns Handler using the current test's ports
     */
    function createHandler(environment: Environment): InviteRootAdminCommandHandler {
        return new InviteRootAdminCommandHandler(
            transaction,
            { load: vi.fn<IAdminWriterPort['load']>(), save },
            { record },
            new ConfigService({
                [ENV.NODE_ENV]: environment,
                [ENV.INITIAL_ROOT_EMAIL]: email,
                [ENV.INITIAL_ROOT_NAME]: 'İpek Kaya',
            }),
        );
    }

    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-07T08:00:00Z') });
        vi.mocked(uuidv7).mockReturnValue('01960000-0000-7000-8000-000000000001');
        vi.mocked(randomUUID).mockReturnValue('01960000-0000-4000-8000-000000000012');
        transaction = {
            start: (work) => work(),
            join: () => Promise.reject(new Error('Provisioning must own its transaction.')),
        };
        start = vi.spyOn(transaction, 'start');
        save = vi.fn<IAdminWriterPort['save']>().mockResolvedValue(undefined);
        record = vi.fn<IAuditPort['record']>().mockResolvedValue(undefined);
    });

    afterEach(() => vi.useRealTimers());

    it('skips provisioning in the test environment before starting a transaction', async () => {
        await createHandler(Environment.TEST).execute();

        expect(start).not.toHaveBeenCalled();
        expect(save).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });

    it.each([Environment.DEVELOPMENT, Environment.PRODUCTION])(
        'writes the configured pending root and its success evidence in one transaction in %s',
        async (environment) => {
            start.mockImplementationOnce(async (work) => {
                expect(save).not.toHaveBeenCalled();
                expect(record).not.toHaveBeenCalled();

                const result = await work();

                expect(save).toHaveBeenCalledOnce();

                const [admin] = save.mock.calls[0]!;

                expect(admin.id).toBe('01960000-0000-7000-8000-000000000001');
                expect(admin.name).toBe('İpek Kaya');
                expect(admin.email).toBe(email);
                expect(admin.toSnapshot().password).toBeNull();
                expect(admin.permissions).toEqual(getHoldablePermissions(PrincipalType.ADMIN));
                expect(admin.permissions).toContain(Permission.ADMIN_ROOT);
                expect(save).toHaveBeenCalledBefore(record);
                expect(record).toHaveBeenCalledExactlyOnceWith({
                    action: AdminAuditAction.ADMIN_CREATED,
                    targetId: admin.id,
                });

                return result;
            });

            await createHandler(environment).execute();

            expect(start).toHaveBeenCalledOnce();
        },
    );

    it.each([ResourceConflictMessage.EMAIL_IN_USE, ResourceConflictMessage.DEFAULT])(
        'allows startup to continue after the account write conflicts with %s',
        async (message) => {
            save.mockRejectedValueOnce(new ResourceConflictException(message));

            await expect(createHandler(Environment.PRODUCTION).execute()).resolves.toBeUndefined();
            expect(start).toHaveBeenCalledOnce();
            expect(record).not.toHaveBeenCalled();
        },
    );

    it.each([
        {
            label: 'the database is unavailable',
            createError: () => new DependencyUnavailableException(),
        },
        {
            label: 'the required delivery job is refused',
            createError: () =>
                new SystemException('Queue refused startup invitation.', {
                    context: { class: InviteRootAdminCommandHandler.name, method: 'execute' },
                }),
        },
    ])('fails startup without success evidence when $label', async ({ createError }) => {
        const error = createError();
        save.mockRejectedValueOnce(error);

        await expect(createHandler(Environment.PRODUCTION).execute()).rejects.toBe(error);
        expect(record).not.toHaveBeenCalled();
    });

    it('propagates a failed audit write to the transaction owner and startup', async () => {
        const error = new DependencyUnavailableException();
        record.mockRejectedValueOnce(error);

        await expect(createHandler(Environment.PRODUCTION).execute()).rejects.toBe(error);
        expect(save).toHaveBeenCalledOnce();
    });

    it('propagates an audit conflict instead of treating it as an account collision', async () => {
        const error = new ResourceConflictException();
        record.mockRejectedValueOnce(error);

        await expect(createHandler(Environment.PRODUCTION).execute()).rejects.toBe(error);
        expect(save).toHaveBeenCalledOnce();
    });
});
