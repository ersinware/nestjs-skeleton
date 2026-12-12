/**
 * @file handler.spec.ts
 * @description Verifies replacement of admin avatars, safe retries, and cleanup following successful persistence.
 */

import type { ITransactionPort } from 'src/core/database';
import type { IAuditPort } from 'src/core/observability/audit';
import type { IStoragePort, StorageCopyRequest, StorageObject } from 'src/core/storage';
import type { IAdminWriterPort } from 'src/module/admin/application/command/port/admin-writer.port';
import { ReplaceAdminAvatarCommand } from 'src/module/admin/application/command/replace-admin-avatar/command';
import { ReplaceAdminAvatarCommandHandler } from 'src/module/admin/application/command/replace-admin-avatar/handler';
import {
    buildAdminPendingAvatarKey,
    buildAdminPermanentAvatarKey,
} from 'src/module/admin/domain/admin-avatar-key.util';
import { Admin } from 'src/module/admin/domain/aggregate/admin.aggregate';
import { AdminAuditAction } from 'src/module/admin/shared/admin-audit';
import { AVATAR_PERMANENT_CACHE_POLICY } from 'src/shared/domain/avatar';
import {
    DependencyUnavailableException,
    ExceptionKind,
    ResourceConflictException,
    ResourceNotFoundException,
} from 'src/shared/exception';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('ReplaceAdminAvatarCommandHandler', () => {
    const /**
         * Account under which avatar objects are stored.
         */
        id = '019a3b7c-8d42-7e19-9a65-c3f821b6d047',
        /**
         * Identity kept across all attempts for the same avatar.
         */
        deliveryId = 'b603fdc2-5c63-4912-b40e-f0bf3b96f156',
        /**
         * Temporary object selected before finalization.
         */
        source = buildAdminPendingAvatarKey(id, deliveryId),
        /**
         * Immutable attachment selected after finalization.
         */
        destination = buildAdminPermanentAvatarKey(id, deliveryId),
        /**
         * The avatar replaced by this delivery.
         */
        previousId = 'c116ffde-c006-4b3f-902c-e658d6ad4142',
        /**
         * Pending object of the predecessor.
         */
        previousSource = buildAdminPendingAvatarKey(id, previousId),
        /**
         * Permanent object of the predecessor.
         */
        previousDestination = buildAdminPermanentAvatarKey(id, previousId),
        /**
         * Metadata needed to make a conditional copy while preserving the original media type.
         */
        metadata = { sizeBytes: 4, etag: 'source-etag', contentType: 'image/png' } as const satisfies StorageObject,
        /**
         * Delivery reused in scenarios that simulate a retry.
         */
        command = new ReplaceAdminAvatarCommand(id, deliveryId, previousId);

    let /**
         * Active account with a pending attachment by default.
         */
        admin: Admin,
        /**
         * Authoritative account lookup.
         */
        load: Mock<IAdminWriterPort['load']>,
        /**
         * Persists the selected permanent attachment.
         */
        save: Mock<IAdminWriterPort['save']>,
        /**
         * Checks whether the source or destination currently exists.
         */
        headObject: Mock<IStoragePort['headObject']>,
        /**
         * Creates the immutable destination.
         */
        copyObject: Mock<IStoragePort['copyObject']>,
        /**
         * Removes temporary and obsolete keys after safe reconciliation.
         */
        deleteObject: Mock<IStoragePort['deleteObject']>,
        /**
         * Records the finalized attachment when it changes.
         */
        record: Mock<IAuditPort['record']>,
        /**
         * Controls completion and failure of the application's write transaction.
         */
        transaction: ITransactionPort,
        /**
         * Handler with isolated outbound dependencies.
         */
        handler: ReplaceAdminAvatarCommandHandler;

    /**
     * Supplies authoritative active-account state for each delivery scenario.
     *
     * @param key Selected object key or null when the attachment is missing.
     * @returns A fresh admin aggregate.
     */
    function createAdmin(key: string | null): Admin {
        return Admin.reconstitute({
            ...Admin.create({ id, name: 'Admin', email: 'admin@example.test' }).toSnapshot(),
            password: 'hash',
            inviteId: null,
            inviteExpiresAt: null,
            inviteRevocationVersion: null,
            avatarKey: key,
        });
    }

    beforeEach(() => {
        admin = createAdmin(source);
        load = vi.fn<IAdminWriterPort['load']>().mockResolvedValue(admin);
        save = vi.fn<IAdminWriterPort['save']>().mockResolvedValue(undefined);
        headObject = vi.fn<IStoragePort['headObject']>().mockResolvedValue(metadata);
        copyObject = vi.fn<IStoragePort['copyObject']>().mockResolvedValue(undefined);
        deleteObject = vi.fn<IStoragePort['deleteObject']>().mockResolvedValue(undefined);
        record = vi.fn<IAuditPort['record']>().mockResolvedValue(undefined);
        transaction = { start: (work) => work(), join: () => Promise.reject(new Error('No ambient transaction.')) };
        handler = new ReplaceAdminAvatarCommandHandler(
            { load, save },
            {
                headObject,
                copyObject,
                deleteObject,
                initiateUpload: vi.fn<IStoragePort['initiateUpload']>(),
                completeMultipart: vi.fn<IStoragePort['completeMultipart']>(),
                abortMultipart: vi.fn<IStoragePort['abortMultipart']>(),
            },
            transaction,
            { record },
        );
    });

    describe('pending delivery', () => {
        it('copies the source with an ETag precondition and cleans up only after the write transaction completes', async () => {
            headObject.mockRejectedValueOnce(new ResourceNotFoundException());
            let releaseCommit: () => void = () => undefined,
                finishWrites: () => void = () => undefined;

            const committed = new Promise<void>((resolve) => {
                    releaseCommit = resolve;
                }),
                written = new Promise<void>((resolve) => {
                    finishWrites = resolve;
                });

            vi.spyOn(transaction, 'start').mockImplementation(async (work) => {
                const result = await work();

                finishWrites();
                await committed;

                return result;
            });

            const execution = handler.execute(command);

            try {
                await Promise.race([written, execution]);

                expect(deleteObject).not.toHaveBeenCalled();
            } finally {
                releaseCommit();
                await execution;
            }

            expect(copyObject).toHaveBeenCalledExactlyOnceWith({
                sourceKey: source,
                destinationKey: destination,
                sourceEtag: metadata.etag,
                contentType: metadata.contentType,
                cache: AVATAR_PERMANENT_CACHE_POLICY,
            } satisfies StorageCopyRequest);
            expect(admin.avatarKey).toBe(destination);
            expect(save).toHaveBeenCalledExactlyOnceWith(admin);
            expect(record).toHaveBeenCalledExactlyOnceWith({
                action: AdminAuditAction.ADMIN_AVATAR_FINALIZED,
                targetId: id,
                detail: { deliveryId },
            });
            expect(deleteObject.mock.calls.flat().sort()).toEqual([source, previousSource, previousDestination].sort());
        });

        it('attaches a copy left by an earlier attempt without reading the source', async () => {
            await handler.execute(command);

            expect(headObject).toHaveBeenCalledExactlyOnceWith(destination);
            expect(copyObject).not.toHaveBeenCalled();
            expect(admin.avatarKey).toBe(destination);
            expect(save).toHaveBeenCalledExactlyOnceWith(admin);
            expect(deleteObject.mock.calls.flat().sort()).toEqual([source, previousSource, previousDestination].sort());
        });

        it.each([ResourceConflictException, ResourceNotFoundException])(
            'attaches the destination when another attempt completed the copy after %s',
            async (CopyError) => {
                headObject.mockRejectedValueOnce(new ResourceNotFoundException());
                copyObject.mockRejectedValueOnce(new CopyError());

                await handler.execute(command);

                expect(headObject).toHaveBeenNthCalledWith(3, destination);
                expect(admin.avatarKey).toBe(destination);
                expect(save).toHaveBeenCalledExactlyOnceWith(admin);
                expect(deleteObject.mock.calls.flat().sort()).toEqual(
                    [source, previousSource, previousDestination].sort(),
                );
            },
        );

        it('keeps the attachment pending when a competing copy does not leave a destination', async () => {
            const error = new ResourceConflictException();

            headObject
                .mockRejectedValueOnce(new ResourceNotFoundException())
                .mockResolvedValueOnce(metadata)
                .mockRejectedValueOnce(new ResourceNotFoundException());
            copyObject.mockRejectedValueOnce(error);

            await expect(handler.execute(command)).rejects.toBe(error);
            expect(admin.avatarKey).toBe(source);
            expect(save).not.toHaveBeenCalled();
            expect(record).not.toHaveBeenCalled();
            expect(deleteObject).not.toHaveBeenCalled();
        });

        it('retries when both source and destination checks report absence', async () => {
            const error = new ResourceNotFoundException();
            headObject.mockRejectedValueOnce(error).mockRejectedValueOnce(error);

            await expect(handler.execute(command)).rejects.toMatchObject({ kind: ExceptionKind.RESOURCE_NOT_FOUND });
            expect(copyObject).not.toHaveBeenCalled();
            expect(save).not.toHaveBeenCalled();
            expect(record).not.toHaveBeenCalled();
            expect(deleteObject).not.toHaveBeenCalled();
        });

        it('preserves storage outage failures without attempting to reconcile or mutate', async () => {
            const error = new DependencyUnavailableException();

            headObject.mockRejectedValueOnce(new ResourceNotFoundException());
            copyObject.mockRejectedValueOnce(error);

            await expect(handler.execute(command)).rejects.toBe(error);
            expect(headObject).toHaveBeenCalledTimes(2);
            expect(save).not.toHaveBeenCalled();
            expect(record).not.toHaveBeenCalled();
            expect(deleteObject).not.toHaveBeenCalled();
        });

        it('does not record success or clean up if saving the attachment fails', async () => {
            const error = new ResourceConflictException();
            save.mockRejectedValueOnce(error);

            await expect(handler.execute(command)).rejects.toBe(error);
            expect(record).not.toHaveBeenCalled();
            expect(deleteObject).not.toHaveBeenCalled();
        });

        it('aborts cleanup if recording the finalized attachment fails', async () => {
            const error = new DependencyUnavailableException();
            record.mockRejectedValueOnce(error);

            await expect(handler.execute(command)).rejects.toBe(error);
            expect(save).toHaveBeenCalledExactlyOnceWith(admin);
            expect(deleteObject).not.toHaveBeenCalled();
        });

        it('preserves cleanup objects if the transaction fails after callback completion', async () => {
            const error = new DependencyUnavailableException();
            vi.spyOn(transaction, 'start').mockImplementation(async (work) => {
                await work();
                throw error;
            });

            await expect(handler.execute(command)).rejects.toBe(error);
            expect(save).toHaveBeenCalledExactlyOnceWith(admin);
            expect(record).toHaveBeenCalledOnce();
            expect(deleteObject).not.toHaveBeenCalled();
        });
    });

    describe('repeated delivery', () => {
        it('resumes cleanup for a committed attachment without another copy or write', async () => {
            const error = new DependencyUnavailableException();
            deleteObject.mockRejectedValueOnce(error);

            await expect(handler.execute(command)).rejects.toBe(error);

            load.mockResolvedValue(Admin.reconstitute(admin.toSnapshot()));

            await handler.execute(command);

            expect(headObject.mock.calls).toEqual([[destination], [destination]]);
            expect(copyObject).not.toHaveBeenCalled();
            expect(save).toHaveBeenCalledExactlyOnceWith(admin);
            expect(record).toHaveBeenCalledOnce();
            expect(deleteObject.mock.calls.flat().sort()).toEqual(
                [source, source, previousSource, previousSource, previousDestination, previousDestination].sort(),
            );
        });

        it('terminates an attached delivery whose permanent object no longer exists', async () => {
            load.mockResolvedValue(createAdmin(destination));
            headObject.mockRejectedValueOnce(new ResourceNotFoundException());

            await expect(handler.execute(command)).rejects.toMatchObject({
                kind: ExceptionKind.TERMINAL_JOB,
                context: { class: ReplaceAdminAvatarCommandHandler.name, method: 'execute' },
            });
            expect(headObject).toHaveBeenCalledExactlyOnceWith(destination);
            expect(copyObject).not.toHaveBeenCalled();
            expect(save).not.toHaveBeenCalled();
            expect(deleteObject).not.toHaveBeenCalled();
        });

        it('preserves a storage outage when checking an attached permanent object', async () => {
            const error = new DependencyUnavailableException();

            load.mockResolvedValue(createAdmin(destination));
            headObject.mockRejectedValueOnce(error);

            await expect(handler.execute(command)).rejects.toBe(error);
            expect(copyObject).not.toHaveBeenCalled();
            expect(deleteObject).not.toHaveBeenCalled();
            expect(save).not.toHaveBeenCalled();
        });
    });

    it.each([
        {
            label: 'newer avatar',
            selected: buildAdminPendingAvatarKey(id, 'newer'),
            obsolete: [previousSource, previousDestination],
        },
        { label: 'previous pending avatar', selected: previousSource, obsolete: [] },
        { label: 'previous permanent avatar', selected: previousDestination, obsolete: [previousSource] },
    ])(
        'cleans only obsolete objects while retaining the $label on superseded delivery',
        async ({ selected, obsolete }) => {
            load.mockResolvedValue(createAdmin(selected));

            await handler.execute(command);

            expect(deleteObject.mock.calls.flat().sort()).toEqual([source, destination, ...obsolete].sort());
            expect(headObject).not.toHaveBeenCalled();
            expect(copyObject).not.toHaveBeenCalled();
            expect(save).not.toHaveBeenCalled();
            expect(record).not.toHaveBeenCalled();
        },
    );

    it('leaves storage untouched when no account is available', async () => {
        load.mockResolvedValue(null);

        await handler.execute(command);

        expect(headObject).not.toHaveBeenCalled();
        expect(copyObject).not.toHaveBeenCalled();
        expect(deleteObject).not.toHaveBeenCalled();
        expect(save).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });

    it('terminates delivery when the account has no attached avatar', async () => {
        load.mockResolvedValue(createAdmin(null));

        await expect(handler.execute(command)).rejects.toMatchObject({
            kind: ExceptionKind.TERMINAL_JOB,
            context: { class: ReplaceAdminAvatarCommandHandler.name, method: 'execute' },
        });

        expect(headObject).not.toHaveBeenCalled();
        expect(copyObject).not.toHaveBeenCalled();
        expect(deleteObject).not.toHaveBeenCalled();
        expect(save).not.toHaveBeenCalled();
    });
});
