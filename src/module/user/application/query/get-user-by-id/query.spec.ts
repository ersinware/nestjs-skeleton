/**
 * @file query.spec.ts
 * @description Verifies the profile cache policy and its compatibility with both invalidation paths.
 */

import type { ICacheEvictionPort } from 'src/core/cache';
import type { IdempotencyRequest } from 'src/core/idempotency';
import { BanUserCommand } from 'src/module/user/application/command/ban-user/command';
import { ConfirmUserEmailChangeCommand } from 'src/module/user/application/command/confirm-user-email-change/command';
import { DeleteUserCommand } from 'src/module/user/application/command/delete-user/command';
import { FinalizeUserAvatarCommand } from 'src/module/user/application/command/finalize-user-avatar/command';
import { ReplaceUserAvatarCommand } from 'src/module/user/application/command/replace-user-avatar/command';
import { ReplaceUserPermissionsCommand } from 'src/module/user/application/command/replace-user-permissions/command';
import { UnbanUserCommand } from 'src/module/user/application/command/unban-user/command';
import { UpdateUserCommand } from 'src/module/user/application/command/update-user/command';
import { UserCacheConsumer } from 'src/module/user/application/consumer/user-cache.consumer';
import { GetUserByIdQuery } from 'src/module/user/application/query/get-user-by-id/query';
import { PrincipalType, type Principal } from 'src/shared/domain/principal';
import { beforeEach, describe, expect, it, vi } from 'vitest';

describe('GetUserByIdQuery', () => {
    const /**
         * Account whose profile cache is invalidated by the mutations.
         */
        id = 'user-42',
        /**
         * Acting administrator for mutations on another account.
         */
        actor: Principal = { id: 'acting-admin', type: PrincipalType.ADMIN, permissions: [] },
        /**
         * Logical request identity for the cache-affecting idempotent commands.
         */
        request: IdempotencyRequest = {
            key: '0b3579ae-3824-459e-abe6-e6d7cffa093e',
            canonicalValue: '["cache-contract","user-42"]',
        };

    let /**
         * Fresh cacheable projection request.
         */
        query: GetUserByIdQuery;

    beforeEach(() => {
        query = new GetUserByIdQuery(id);
    });

    it('uses the stable user namespace and isolates different accounts', () => {
        expect(query.cacheKey()).toBe('u:user-42');
        expect(new GetUserByIdQuery('user-43').cacheKey()).toBe('u:user-43');
        expect(query.cacheTtlSeconds).toBe(300);
    });

    it.each([
        ['ban', () => new BanUserCommand(id, actor)],
        ['email confirmation', () => new ConfirmUserEmailChangeCommand(request, id, 'verified-proof')],
        ['deletion', () => new DeleteUserCommand(request, id)],
        ['avatar finalization', () => new FinalizeUserAvatarCommand(id, 'avatar-1')],
        ['avatar replacement', () => new ReplaceUserAvatarCommand(id, 'avatar-2', 'avatar-1')],
        ['permission replacement', () => new ReplaceUserPermissionsCommand(id, [], actor)],
        ['unban', () => new UnbanUserCommand(id, actor)],
        ['profile update', () => new UpdateUserCommand(id, 'Updated name')],
    ] as const)('uses the same eviction key after %s', (_, createCommand) => {
        expect(createCommand().invalidatedKeys()).toEqual([query.cacheKey()]);
    });

    it('uses the same eviction key when a durable invalidation is consumed', async () => {
        const _delete = vi.fn<ICacheEvictionPort['delete']>().mockResolvedValue(undefined);
        await new UserCacheConsumer({ delete: _delete }).consume({
            aggregateId: id,
            deliveryId: 'cache-delivery',
        });

        expect(_delete).toHaveBeenCalledExactlyOnceWith(query.cacheKey());
    });
});
