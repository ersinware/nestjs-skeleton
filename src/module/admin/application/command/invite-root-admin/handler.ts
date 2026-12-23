/**
 * @file handler.ts
 * @description Persists startup root provisioning and its audit evidence.
 */

import { Inject } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { ENV, Environment } from 'src/core/config';
import { TOKEN_TRANSACTION_PORT, type ITransactionPort } from 'src/core/database';
import { TOKEN_AUDIT_PORT, type IAuditPort } from 'src/core/observability/audit';
import { InviteRootAdminCommand } from 'src/module/admin/application/command/invite-root-admin/command';
import {
    TOKEN_ADMIN_WRITER_PORT,
    type IAdminWriterPort,
} from 'src/module/admin/application/command/port/admin-writer.port';
import { Admin } from 'src/module/admin/domain/aggregate/admin.aggregate';
import { AdminAuditAction } from 'src/module/admin/shared/admin-audit';
import { ExceptionKind, isExceptionOfKind } from 'src/shared/exception';
import { uuidv7 } from 'uuidv7';

/**
 * Creates the pending account, delivery job and audit together while the address is unclaimed.
 */
@CommandHandler(InviteRootAdminCommand)
export class InviteRootAdminCommandHandler implements ICommandHandler<InviteRootAdminCommand> {
    /**
     * Initializes the transaction and persistence dependencies.
     *
     * @param transactionPort Owns the transaction for provisioning
     * @param adminWriterPort Persists the account and its delivery job
     * @param auditPort Persists provisioning outcomes
     * @param configService Provides the validated environment and root identity
     */
    constructor(
        @Inject(TOKEN_TRANSACTION_PORT) private readonly transactionPort: ITransactionPort,
        @Inject(TOKEN_ADMIN_WRITER_PORT) private readonly adminWriterPort: IAdminWriterPort,
        @Inject(TOKEN_AUDIT_PORT) private readonly auditPort: IAuditPort,
        private readonly configService: ConfigService,
    ) {}

    /**
     * Provisions an invitation when the write transaction can claim the account.
     *
     * @throws {DependencyUnavailableException} When required database operations are unavailable
     * @throws {SystemException} When the account is ineligible for provisioning or the required job is not accepted
     */
    async execute() {
        if (this.configService.getOrThrow<Environment>(ENV.NODE_ENV) === Environment.TEST) {
            return;
        }

        const admin = Admin.createInitialRoot({
            id: uuidv7(),
            email: this.configService.getOrThrow<string>(ENV.INITIAL_ROOT_EMAIL),
            name: this.configService.getOrThrow<string>(ENV.INITIAL_ROOT_NAME),
        });

        let accountSaved = false;

        try {
            await this.transactionPort.start(async () => {
                await this.adminWriterPort.save(admin);
                accountSaved = true;

                await this.auditPort.record({ action: AdminAuditAction.ADMIN_CREATED, targetId: admin.id });
            });
        } catch (error) {
            if (!accountSaved && isExceptionOfKind(error, ExceptionKind.RESOURCE_CONFLICT)) {
                return;
            }

            throw error;
        }
    }
}
