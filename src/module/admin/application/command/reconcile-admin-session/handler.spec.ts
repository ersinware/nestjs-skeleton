/**
 * @file handler.spec.ts
 * @description Verifies authoritative session-version reconciliation and retryable failure propagation.
 */

import type { ISessionPort } from 'src/core/security/session';
import { ReconcileAdminSessionCommand } from 'src/module/admin/application/command/reconcile-admin-session/command';
import { ReconcileAdminSessionCommandHandler } from 'src/module/admin/application/command/reconcile-admin-session/handler';
import type { IGetAdminSessionVersionPort } from 'src/module/admin/application/query/get-admin-session-version/port';
import { PrincipalType } from 'src/shared/domain/principal';
import { DependencyUnavailableException } from 'src/shared/exception';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('ReconcileAdminSessionCommandHandler', () => {
    let /**
         * Reads the authoritative session version for the job target.
         */
        getSessionVersion: Mock<IGetAdminSessionVersionPort['getSessionVersion']>,
        /**
         * Captures the access-session floor sent to the session store.
         */
        setVersion: Mock<ISessionPort['setVersion']>,
        /**
         * Handler with isolated port boundaries.
         */
        handler: ReconcileAdminSessionCommandHandler;

    beforeEach(() => {
        getSessionVersion = vi
            .fn<IGetAdminSessionVersionPort['getSessionVersion']>()
            .mockResolvedValue({ sessionVersion: 7 });
        setVersion = vi.fn<ISessionPort['setVersion']>().mockResolvedValue(undefined);

        handler = new ReconcileAdminSessionCommandHandler(
            { getSessionVersion },
            {
                openSession: vi.fn<ISessionPort['openSession']>(),
                findSessionRequestReplay: vi.fn<ISessionPort['findSessionRequestReplay']>(),
                rotateSession: vi.fn<ISessionPort['rotateSession']>(),
                closeSession: vi.fn<ISessionPort['closeSession']>(),
                isSessionActive: vi.fn<ISessionPort['isSessionActive']>(),
                setVersion,
                getVersion: vi.fn<ISessionPort['getVersion']>(),
            },
        );
    });

    it('reconciles the current persisted version to the admin session namespace', async () => {
        await handler.execute(new ReconcileAdminSessionCommand('target-admin'));

        expect(getSessionVersion).toHaveBeenCalledExactlyOnceWith('target-admin');
        expect(setVersion).toHaveBeenCalledExactlyOnceWith('target-admin', PrincipalType.ADMIN, 7);
    });

    it('does not write a session floor when the admin row is absent', async () => {
        getSessionVersion.mockResolvedValueOnce(null);

        await handler.execute(new ReconcileAdminSessionCommand('target-admin'));

        expect(setVersion).not.toHaveBeenCalled();
    });

    it('propagates a failed authoritative read without updating the session store', async () => {
        const error = new DependencyUnavailableException();

        getSessionVersion.mockRejectedValueOnce(error);

        await expect(handler.execute(new ReconcileAdminSessionCommand('target-admin'))).rejects.toBe(error);
        expect(setVersion).not.toHaveBeenCalled();
    });

    it('propagates session store unavailability so the queue can retry', async () => {
        const error = new DependencyUnavailableException();

        setVersion.mockRejectedValueOnce(error);

        await expect(handler.execute(new ReconcileAdminSessionCommand('target-admin'))).rejects.toBe(error);
    });
});
