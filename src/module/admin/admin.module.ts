/**
 * @file admin.module.ts
 * @description Wires the admin bounded context.
 */

import { Module, type OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { ENV } from 'src/core/config';
import { CommandPipeline, CqrsPipelineModule } from 'src/core/cqrs';
import { DatabaseModule } from 'src/core/database';
import { EmailModule } from 'src/core/email';
import { IdempotencyModule } from 'src/core/idempotency';
import { JobQueueModule } from 'src/core/job-queue';
import { AuditModule } from 'src/core/observability/audit';
import { ErrorReporterModule } from 'src/core/observability/error-reporter';
import { EmailChangeModule } from 'src/core/security/email-change';
import { HashingModule } from 'src/core/security/hashing';
import { SessionModule } from 'src/core/security/session';
import { JwtTokenAdapter, TokenModule, type ITokenPort } from 'src/core/security/token';
import { StorageModule } from 'src/core/storage';
import { AdminFacade } from 'src/module/admin/admin.facade';
import {
    ADMIN_INVITE_TOKEN_TYPE,
    TOKEN_ADMIN_INVITE_TOKEN_PORT,
} from 'src/module/admin/application/admin-invite-token';
import { ActivateAdminCommandHandler } from 'src/module/admin/application/command/activate-admin/handler';
import { BanAdminCommandHandler } from 'src/module/admin/application/command/ban-admin/handler';
import { ChangeAdminPasswordCommandHandler } from 'src/module/admin/application/command/change-admin-password/handler';
import { ConfirmAdminEmailChangeCommandHandler } from 'src/module/admin/application/command/confirm-admin-email-change/handler';
import { DeleteAdminCommandHandler } from 'src/module/admin/application/command/delete-admin/handler';
import { FinalizeAdminAvatarCommandHandler } from 'src/module/admin/application/command/finalize-admin-avatar/handler';
import { InitiateAdminActivationCommandHandler } from 'src/module/admin/application/command/initiate-admin-activation/handler';
import { InitiateAdminAvatarChangeCommandHandler } from 'src/module/admin/application/command/initiate-admin-avatar-change/handler';
import { InitiateAdminEmailChangeCommandHandler } from 'src/module/admin/application/command/initiate-admin-email-change/handler';
import { InviteAdminCommandHandler } from 'src/module/admin/application/command/invite-admin/handler';
import { InviteRootAdminCommand } from 'src/module/admin/application/command/invite-root-admin/command';
import { InviteRootAdminCommandHandler } from 'src/module/admin/application/command/invite-root-admin/handler';
import { TOKEN_ADMIN_EMAIL_CHANGE_NOTIFICATION_WRITER_PORT } from 'src/module/admin/application/command/port/admin-email-change-notification-writer.port';
import { TOKEN_ADMIN_WRITER_PORT } from 'src/module/admin/application/command/port/admin-writer.port';
import { ReInviteAdminCommandHandler } from 'src/module/admin/application/command/re-invite-admin/handler';
import { ReconcileAdminSessionCommandHandler } from 'src/module/admin/application/command/reconcile-admin-session/handler';
import { ReplaceAdminAvatarCommandHandler } from 'src/module/admin/application/command/replace-admin-avatar/handler';
import { ReplaceAdminPermissionsCommandHandler } from 'src/module/admin/application/command/replace-admin-permissions/handler';
import { RevokeAdminSessionsCommandHandler } from 'src/module/admin/application/command/revoke-admin-sessions/handler';
import { SendAdminEmailChangeNotificationCommandHandler } from 'src/module/admin/application/command/send-admin-email-change-notification/handler';
import { SendAdminEmailConfirmationCommandHandler } from 'src/module/admin/application/command/send-admin-email-confirmation/handler';
import { SendAdminInviteCommandHandler } from 'src/module/admin/application/command/send-admin-invite/handler';
import { SendAdminRefreshReuseNoticeCommandHandler } from 'src/module/admin/application/command/send-admin-refresh-reuse-notice/handler';
import { UnbanAdminCommandHandler } from 'src/module/admin/application/command/unban-admin/handler';
import { UpdateAdminCommandHandler } from 'src/module/admin/application/command/update-admin/handler';
import { AdminAvatarFinalizeConsumer } from 'src/module/admin/application/consumer/admin-avatar-finalize.consumer';
import { AdminAvatarReplaceConsumer } from 'src/module/admin/application/consumer/admin-avatar-replace.consumer';
import { AdminEmailChangeNotificationConsumer } from 'src/module/admin/application/consumer/admin-email-change-notification.consumer';
import { AdminEmailConfirmationConsumer } from 'src/module/admin/application/consumer/admin-email-confirmation.consumer';
import { AdminInviteConsumer } from 'src/module/admin/application/consumer/admin-invite.consumer';
import { AdminRefreshReuseNoticeConsumer } from 'src/module/admin/application/consumer/admin-refresh-reuse-notice.consumer';
import { AdminSessionRevocationLogoutAllConsumer } from 'src/module/admin/application/consumer/admin-session-revocation-logout-all.consumer';
import { AdminSessionRevocationRefreshReuseConsumer } from 'src/module/admin/application/consumer/admin-session-revocation-refresh-reuse.consumer';
import { AdminSessionConsumer } from 'src/module/admin/application/consumer/admin-session.consumer';
import { GetAdminByIdQueryHandler } from 'src/module/admin/application/query/get-admin-by-id/handler';
import { TOKEN_GET_ADMIN_BY_ID_PORT } from 'src/module/admin/application/query/get-admin-by-id/port';
import { GetAdminCredentialsByEmailQueryHandler } from 'src/module/admin/application/query/get-admin-credentials-by-email/handler';
import { TOKEN_GET_ADMIN_CREDENTIALS_BY_EMAIL_PORT } from 'src/module/admin/application/query/get-admin-credentials-by-email/port';
import { TOKEN_GET_ADMIN_EMAIL_CHANGE_NOTIFICATION_RECIPIENT_PORT } from 'src/module/admin/application/query/get-admin-email-change-notification-recipient/port';
import { TOKEN_GET_ADMIN_EMAIL_CONFIRMATION_RECIPIENT_PORT } from 'src/module/admin/application/query/get-admin-email-confirmation-recipient/port';
import { TOKEN_GET_ADMIN_INVITE_RECIPIENT_PORT } from 'src/module/admin/application/query/get-admin-invite-recipient/port';
import { GetAdminRefreshStateQueryHandler } from 'src/module/admin/application/query/get-admin-refresh-state/handler';
import { TOKEN_GET_ADMIN_REFRESH_STATE_PORT } from 'src/module/admin/application/query/get-admin-refresh-state/port';
import { TOKEN_GET_ADMIN_SESSION_VERSION_PORT } from 'src/module/admin/application/query/get-admin-session-version/port';
import { GetFreshAdminByIdQueryHandler } from 'src/module/admin/application/query/get-fresh-admin-by-id/handler';
import { TOKEN_GET_FRESH_ADMIN_BY_ID_PORT } from 'src/module/admin/application/query/get-fresh-admin-by-id/port';
import { TOKEN_IS_ADMIN_EMAIL_IN_USE_PORT } from 'src/module/admin/application/query/is-admin-email-in-use/port';
import { ListAdminPermissionCatalogQueryHandler } from 'src/module/admin/application/query/list-admin-permission-catalog/handler';
import { ListAdminsQueryHandler } from 'src/module/admin/application/query/list-admins/handler';
import { TOKEN_LIST_ADMINS_PORT } from 'src/module/admin/application/query/list-admins/port';
import { AdminEmailChangeNotificationWriterAdapter } from 'src/module/admin/infrastructure/adapter/admin-email-change-notification-writer.adapter';
import { AdminReaderAdapter } from 'src/module/admin/infrastructure/adapter/admin-reader.adapter';
import { AdminReplicaReaderAdapter } from 'src/module/admin/infrastructure/adapter/admin-replica-reader.adapter';
import { AdminWriterAdapter } from 'src/module/admin/infrastructure/adapter/admin-writer.adapter';
import { AdminController } from 'src/module/admin/presentation/controller/admin.controller';

/**
 * Wires the admin context and exposes its facade.
 */
@Module({
    imports: [
        AuditModule,
        ErrorReporterModule,
        DatabaseModule,
        IdempotencyModule,
        JobQueueModule,
        HashingModule,
        SessionModule,
        TokenModule,
        EmailChangeModule,
        StorageModule,
        EmailModule,
        CqrsPipelineModule,
        JobQueueModule.forFeature(
            [
                AdminEmailConfirmationConsumer,
                AdminEmailChangeNotificationConsumer,
                AdminInviteConsumer,
                AdminAvatarFinalizeConsumer,
                AdminAvatarReplaceConsumer,
                AdminRefreshReuseNoticeConsumer,
                AdminSessionConsumer,
                AdminSessionRevocationLogoutAllConsumer,
                AdminSessionRevocationRefreshReuseConsumer,
            ],
            [CqrsPipelineModule],
        ),
    ],
    controllers: [AdminController],
    providers: [
        AdminFacade,
        InviteRootAdminCommandHandler,
        InviteAdminCommandHandler,
        SendAdminInviteCommandHandler,
        SendAdminRefreshReuseNoticeCommandHandler,
        ActivateAdminCommandHandler,
        InitiateAdminActivationCommandHandler,
        InitiateAdminAvatarChangeCommandHandler,
        FinalizeAdminAvatarCommandHandler,
        ReInviteAdminCommandHandler,
        UpdateAdminCommandHandler,
        ReplaceAdminAvatarCommandHandler,
        ChangeAdminPasswordCommandHandler,
        ConfirmAdminEmailChangeCommandHandler,
        InitiateAdminEmailChangeCommandHandler,
        SendAdminEmailConfirmationCommandHandler,
        SendAdminEmailChangeNotificationCommandHandler,
        DeleteAdminCommandHandler,
        BanAdminCommandHandler,
        UnbanAdminCommandHandler,
        ReplaceAdminPermissionsCommandHandler,
        RevokeAdminSessionsCommandHandler,
        ReconcileAdminSessionCommandHandler,
        ListAdminsQueryHandler,
        ListAdminPermissionCatalogQueryHandler,
        GetAdminByIdQueryHandler,
        GetFreshAdminByIdQueryHandler,
        GetAdminCredentialsByEmailQueryHandler,
        GetAdminRefreshStateQueryHandler,
        { provide: TOKEN_ADMIN_WRITER_PORT, useClass: AdminWriterAdapter },
        {
            provide: TOKEN_ADMIN_EMAIL_CHANGE_NOTIFICATION_WRITER_PORT,
            useClass: AdminEmailChangeNotificationWriterAdapter,
        },
        { provide: TOKEN_GET_ADMIN_REFRESH_STATE_PORT, useClass: AdminReaderAdapter },
        { provide: TOKEN_IS_ADMIN_EMAIL_IN_USE_PORT, useExisting: TOKEN_GET_ADMIN_REFRESH_STATE_PORT },
        { provide: TOKEN_GET_ADMIN_EMAIL_CONFIRMATION_RECIPIENT_PORT, useExisting: TOKEN_GET_ADMIN_REFRESH_STATE_PORT },
        {
            provide: TOKEN_GET_ADMIN_EMAIL_CHANGE_NOTIFICATION_RECIPIENT_PORT,
            useExisting: TOKEN_GET_ADMIN_REFRESH_STATE_PORT,
        },
        { provide: TOKEN_GET_FRESH_ADMIN_BY_ID_PORT, useExisting: TOKEN_GET_ADMIN_REFRESH_STATE_PORT },
        { provide: TOKEN_GET_ADMIN_CREDENTIALS_BY_EMAIL_PORT, useExisting: TOKEN_GET_ADMIN_REFRESH_STATE_PORT },
        { provide: TOKEN_GET_ADMIN_INVITE_RECIPIENT_PORT, useExisting: TOKEN_GET_ADMIN_REFRESH_STATE_PORT },
        { provide: TOKEN_GET_ADMIN_SESSION_VERSION_PORT, useExisting: TOKEN_GET_ADMIN_REFRESH_STATE_PORT },
        { provide: TOKEN_LIST_ADMINS_PORT, useClass: AdminReplicaReaderAdapter },
        { provide: TOKEN_GET_ADMIN_BY_ID_PORT, useExisting: TOKEN_LIST_ADMINS_PORT },
        {
            inject: [JwtService, ConfigService],
            provide: TOKEN_ADMIN_INVITE_TOKEN_PORT,
            useFactory: (
                jwtService: JwtService,
                configService: ConfigService,
            ): ITokenPort<typeof ADMIN_INVITE_TOKEN_TYPE> =>
                new JwtTokenAdapter(jwtService, configService.getOrThrow<string>(ENV.JWT_INVITE_SECRET)),
        },
    ],
    exports: [AdminFacade],
})
export class AdminModule implements OnApplicationBootstrap {
    /**
     * Initializes the admin module's startup dependencies.
     *
     * @param commandPipeline Dispatches provisioning after CQRS registers its handlers
     */
    constructor(private readonly commandPipeline: CommandPipeline) {}

    /**
     * Runs initial root provisioning before the API starts serving traffic.
     */
    async onApplicationBootstrap() {
        await this.commandPipeline.execute(new InviteRootAdminCommand());
    }
}
