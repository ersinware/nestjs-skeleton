/**
 * @file audit-context.spec.ts
 * @description Verifies ambient actor attribution and isolation of audited exceptions.
 */

import {
    getAuditContext,
    isExceptionAudited,
    markExceptionAsAudited,
    publishAuditActor,
    runWithAuditContext,
} from 'src/core/observability/audit/audit-context';
import { PrincipalType } from 'src/shared/domain/principal';
import { describe, expect, it } from 'vitest';

describe('audit context', () => {
    it('leaves no attribution or exception marks outside an active context', () => {
        const error = new Error('Access denied.');

        publishAuditActor('user-42', PrincipalType.USER);
        markExceptionAsAudited(error);

        expect(getAuditContext()).toBeUndefined();
        expect(isExceptionAudited(error)).toBe(false);
    });

    it('keeps actor attribution and exception marks separate across overlapping async scopes', async () => {
        const error = new Error('Access denied.'),
            [first, second] = await Promise.all([
                runWithAuditContext({ remoteAddress: '192.0.2.10', route: '/users/me', method: 'GET' }, async () => {
                    publishAuditActor('user-42', PrincipalType.USER);
                    markExceptionAsAudited(error);
                    await Promise.resolve();

                    return { context: getAuditContext(), audited: isExceptionAudited(error) };
                }),
                runWithAuditContext({ remoteAddress: '192.0.2.11', route: '/admins/me', method: 'GET' }, async () => {
                    publishAuditActor('admin-42', PrincipalType.ADMIN);
                    await Promise.resolve();

                    return { context: getAuditContext(), audited: isExceptionAudited(error) };
                }),
            ]);

        expect(first).toStrictEqual({
            context: {
                remoteAddress: '192.0.2.10',
                route: '/users/me',
                method: 'GET',
                actorId: 'user-42',
                actorType: PrincipalType.USER,
            },
            audited: true,
        });
        expect(second).toStrictEqual({
            context: {
                remoteAddress: '192.0.2.11',
                route: '/admins/me',
                method: 'GET',
                actorId: 'admin-42',
                actorType: PrincipalType.ADMIN,
            },
            audited: false,
        });
        expect(getAuditContext()).toBeUndefined();
        expect(isExceptionAudited(error)).toBe(false);
    });

    it('recognizes only the exact exception marked in the current context', () => {
        const error = new Error('Access denied.');

        runWithAuditContext({ remoteAddress: '192.0.2.10', route: '/users/me', method: 'GET' }, () => {
            expect(isExceptionAudited(error)).toBe(false);

            markExceptionAsAudited(error);

            expect(isExceptionAudited(error)).toBe(true);
            expect(isExceptionAudited(new Error('Access denied.'))).toBe(false);
        });
    });

    it.each([null, undefined, 'Access denied.'])('treats %j as unaudited inside an active context', (value) => {
        expect(
            runWithAuditContext({ remoteAddress: '192.0.2.10', route: '/users/me', method: 'GET' }, () =>
                isExceptionAudited(value),
            ),
        ).toBe(false);
    });
});
