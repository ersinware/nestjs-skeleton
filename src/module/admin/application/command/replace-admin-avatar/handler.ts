/**
 * @file handler.ts
 * @description Replaces an admin avatar and resumes obsolete-object cleanup across retries.
 */

import { Inject } from '@nestjs/common';
import { CommandHandler, ICommandHandler } from '@nestjs/cqrs';
import { TOKEN_TRANSACTION_PORT, type ITransactionPort } from 'src/core/database';
import { TOKEN_AUDIT_PORT, type IAuditPort } from 'src/core/observability/audit';
import { TOKEN_STORAGE_PORT, type IStoragePort, type StorageObject } from 'src/core/storage';
import {
    TOKEN_ADMIN_WRITER_PORT,
    type IAdminWriterPort,
} from 'src/module/admin/application/command/port/admin-writer.port';
import { ReplaceAdminAvatarCommand } from 'src/module/admin/application/command/replace-admin-avatar/command';
import {
    buildAdminPendingAvatarKey,
    buildAdminPermanentAvatarKey,
} from 'src/module/admin/domain/admin-avatar-key.util';
import { AdminAuditAction } from 'src/module/admin/shared/admin-audit';
import { AVATAR_PERMANENT_CACHE_POLICY, AvatarDeliveryState } from 'src/shared/domain/avatar';
import {
    ExceptionKind,
    ResourceNotFoundException,
    SystemException,
    TerminalJobException,
    isExceptionOfKind,
    isExceptionWithAudit,
} from 'src/shared/exception';

/**
 * Reconciles avatar delivery retries without replacing immutable destinations or newer selections.
 */
@CommandHandler(ReplaceAdminAvatarCommand)
export class ReplaceAdminAvatarCommandHandler implements ICommandHandler<ReplaceAdminAvatarCommand, void> {
    /**
     * Initializes the owner persistence and storage dependencies.
     *
     * @param adminWriterPort Loads and saves non-deleted accounts on the primary
     * @param storagePort Copies and deletes objects outside the database transaction
     * @param transactionPort Commits the key transition and its audit together
     * @param auditPort Records one committed attachment transition
     */
    constructor(
        @Inject(TOKEN_ADMIN_WRITER_PORT) private readonly adminWriterPort: IAdminWriterPort,
        @Inject(TOKEN_STORAGE_PORT) private readonly storagePort: IStoragePort,
        @Inject(TOKEN_TRANSACTION_PORT) private readonly transactionPort: ITransactionPort,
        @Inject(TOKEN_AUDIT_PORT) private readonly auditPort: IAuditPort,
    ) {}

    /**
     * Copies the selected avatar, commits its permanent key with audit, and deletes obsolete avatar objects.
     *
     * @param command Account and immutable new/previous avatar identities retained for cleanup
     * @throws {ResourceConflictException} When concurrent state prevents attachment or the copy cannot be reconciled
     * @throws {TerminalJobException} When no avatar is attached or the attached permanent object is missing
     * @throws {ResourceNotFoundException} When the expected source is missing or the failed copy cannot be reconciled
     * @throws {InvalidInputException} When the source object exceeds the storage single-copy limit
     * @throws {DependencyUnavailableException} When storage or required database persistence is unavailable
     * @throws {SystemException} When storage configuration, metadata, or authorization fails, or the loaded aggregate is deleted
     */
    async execute(command: ReplaceAdminAvatarCommand) {
        const { id, deliveryId, previousAvatarId } = command,
            sourceKey = buildAdminPendingAvatarKey(id, deliveryId),
            destinationKey = buildAdminPermanentAvatarKey(id, deliveryId),
            admin = await this.adminWriterPort.load(id);

        if (!admin) {
            // Writer loads exclude soft-deleted accounts; their avatars must be retained.
            return;
        }

        let deliveryState: AvatarDeliveryState, obsoleteKeys: readonly string[];

        try {
            deliveryState = admin.getAvatarDeliveryState(deliveryId);
            obsoleteKeys = admin.getObsoleteAvatarKeys(previousAvatarId);
        } catch (error) {
            if (isExceptionWithAudit(error)) {
                await this.auditPort.record({ ...error.audit, targetId: admin.id }, { markExceptionAsAudited: error });
            }

            throw error;
        }

        switch (deliveryState) {
            case AvatarDeliveryState.MISSING:
                throw new TerminalJobException('The admin has no attached avatar.', {
                    context: { class: this.constructor.name, method: this.execute.name },
                });
            case AvatarDeliveryState.SUPERSEDED:
                await Promise.all(
                    [sourceKey, destinationKey, ...obsoleteKeys].map((key) => this.storagePort.deleteObject(key)),
                );

                return;
            case AvatarDeliveryState.FINALIZED:
                // Never recopy a source recreated through a still-valid PUT URL after cleanup.
                if ((await this.findObject(destinationKey)) === null) {
                    throw new TerminalJobException('The attached permanent admin avatar object is missing.', {
                        context: { class: this.constructor.name, method: this.execute.name },
                    });
                }

                await Promise.all([...obsoleteKeys, sourceKey].map((key) => this.storagePort.deleteObject(key)));

                return;
            case AvatarDeliveryState.PENDING:
                break;
            default:
                this.assertNeverDeliveryState(deliveryState);
        }

        const destinationObject = await this.findObject(destinationKey);

        // Reuse a copy left by an earlier attempt before reading or copying its source again.
        if (destinationObject === null) {
            const sourceObject = await this.findObject(sourceKey);

            // An expired attempt may have created the destination and deleted the source between these reads.
            // Retry with fresh account and object state before deciding that the source is permanently lost.
            if (sourceObject === null) {
                throw new ResourceNotFoundException();
            }

            try {
                await this.storagePort.copyObject({
                    sourceKey,
                    destinationKey,
                    sourceEtag: sourceObject.etag,
                    contentType: sourceObject.contentType!,
                    cache: AVATAR_PERMANENT_CACHE_POLICY,
                });
            } catch (error) {
                if (
                    !isExceptionOfKind(error, ExceptionKind.RESOURCE_CONFLICT) &&
                    !isExceptionOfKind(error, ExceptionKind.RESOURCE_NOT_FOUND)
                ) {
                    throw error;
                }

                // An expired attempt can overlap its retry and finish the copy before this failure.
                if (!(await this.findObject(destinationKey))) {
                    throw error;
                }
            }
        }

        let changed: boolean;

        try {
            changed = admin.finalizeAvatar(sourceKey, destinationKey, deliveryId);
        } catch (error) {
            if (isExceptionWithAudit(error)) {
                await this.auditPort.record({ ...error.audit, targetId: admin.id }, { markExceptionAsAudited: error });
            }

            throw error;
        }

        if (changed) {
            await this.transactionPort.start(async () => {
                await this.adminWriterPort.save(admin);
                await this.auditPort.record({
                    action: AdminAuditAction.ADMIN_AVATAR_FINALIZED,
                    targetId: admin.id,
                    detail: { deliveryId },
                });
            });
        }

        // The replacement is committed. An earlier attempt may have left both forms of its predecessor.
        await Promise.all([...obsoleteKeys, sourceKey].map((key) => this.storagePort.deleteObject(key)));
    }

    /**
     * Rejects unhandled delivery states when the domain vocabulary changes.
     *
     * @param state Exhausted delivery state
     */
    private assertNeverDeliveryState(state: never): never {
        throw new SystemException(`Unhandled avatar delivery state: ${String(state)}.`, {
            context: { class: this.constructor.name, method: this.execute.name },
        });
    }

    /**
     * Converts only missing-object failures to null so reconciliation can distinguish absence from outages.
     *
     * @param key Object key selected by the owner
     * @returns Stored metadata, or null when the object is missing
     * @throws {DependencyUnavailableException} When storage is unavailable
     * @throws {SystemException} When storage configuration or authorization fails, or object metadata is incomplete
     */
    private async findObject(key: string): Promise<StorageObject | null> {
        try {
            return await this.storagePort.headObject(key);
        } catch (error) {
            if (isExceptionOfKind(error, ExceptionKind.RESOURCE_NOT_FOUND)) {
                return null;
            }

            throw error;
        }
    }
}
