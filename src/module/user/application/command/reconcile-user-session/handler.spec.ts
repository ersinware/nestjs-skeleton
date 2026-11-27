/**
 * @file handler.spec.ts
 * @description Verifies authoritative session-version reconciliation and retryable failure propagation.
 */

import type { ISessionPort } from 'src/core/security/session';
import { ReconcileUserSessionCommand } from 'src/module/user/application/command/reconcile-user-session/command';
import { ReconcileUserSessionCommandHandler } from 'src/module/user/application/command/reconcile-user-session/handler';
import type { IGetUserSessionVersionPort } from 'src/module/user/application/query/get-user-session-version/port';
import { PrincipalType } from 'src/shared/domain/principal';
import { DependencyUnavailableException } from 'src/shared/exception';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('ReconcileUserSessionCommandHandler', () => {
    let /**
         * Reads the authoritative session version for the job target.
         */
        getSessionVersion: Mock<IGetUserSessionVersionPort['getSessionVersion']>,
        /**
         * Captures the access-session floor sent to the session store.
         */
        setVersion: Mock<ISessionPort['setVersion']>,
        /**
         * Handler with isolated port boundaries.
         */
        handler: ReconcileUserSessionCommandHandler;

    beforeEach(() => {
        getSessionVersion = vi
            .fn<IGetUserSessionVersionPort['getSessionVersion']>()
            .mockResolvedValue({ sessionVersion: 7 });
        setVersion = vi.fn<ISessionPort['setVersion']>().mockResolvedValue(undefined);

        handler = new ReconcileUserSessionCommandHandler(
            {
                openSession: vi.fn<ISessionPort['openSession']>(),
                findSessionRequestReplay: vi.fn<ISessionPort['findSessionRequestReplay']>(),
                rotateSession: vi.fn<ISessionPort['rotateSession']>(),
                closeSession: vi.fn<ISessionPort['closeSession']>(),
                isSessionActive: vi.fn<ISessionPort['isSessionActive']>(),
                setVersion,
                getVersion: vi.fn<ISessionPort['getVersion']>(),
            },
            { getSessionVersion },
        );
    });

    it('reconciles the current persisted version to the user session namespace', async () => {
        const command = new ReconcileUserSessionCommand('target-user');
        await handler.execute(command);

        expect(getSessionVersion).toHaveBeenCalledExactlyOnceWith(command.id);
        expect(setVersion).toHaveBeenCalledExactlyOnceWith(command.id, PrincipalType.USER, 7);
    });

    it('does not write a session floor when the user row is absent', async () => {
        getSessionVersion.mockResolvedValueOnce(null);

        await handler.execute(new ReconcileUserSessionCommand('target-user'));

        expect(setVersion).not.toHaveBeenCalled();
    });

    it('propagates a failed authoritative read without updating the session store', async () => {
        const error = new DependencyUnavailableException();
        getSessionVersion.mockRejectedValueOnce(error);

        await expect(handler.execute(new ReconcileUserSessionCommand('target-user'))).rejects.toBe(error);
        expect(setVersion).not.toHaveBeenCalled();
    });

    it('propagates session store unavailability so the queue can retry', async () => {
        const error = new DependencyUnavailableException();
        setVersion.mockRejectedValueOnce(error);

        await expect(handler.execute(new ReconcileUserSessionCommand('target-user'))).rejects.toBe(error);
    });
});
