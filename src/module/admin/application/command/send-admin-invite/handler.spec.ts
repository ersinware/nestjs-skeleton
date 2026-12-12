/**
 * @file handler.spec.ts
 * @description Verifies stable invitation claims, safe activation links, and email delivery outcomes.
 */

import { ConfigService } from '@nestjs/config';
import { ENV } from 'src/core/config';
import type { IEmailerPort } from 'src/core/email';
import type { ITokenPort } from 'src/core/security/token';
import { ADMIN_INVITE_TOKEN_TYPE } from 'src/module/admin/application/admin-invite-token';
import { SendAdminInviteCommand } from 'src/module/admin/application/command/send-admin-invite/command';
import { SendAdminInviteCommandHandler } from 'src/module/admin/application/command/send-admin-invite/handler';
import type { IGetAdminInviteRecipientPort } from 'src/module/admin/application/query/get-admin-invite-recipient/port';
import {
    DependencyUnavailableException,
    ExceptionKind,
    ResourceConflictException,
    SystemException,
} from 'src/shared/exception';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('SendAdminInviteCommandHandler', () => {
    /**
     * One logical delivery reused for both original attempts and retries.
     */
    const command = new SendAdminInviteCommand('admin-1', 'invite-1', 'admin-invites');

    let /**
         * Reads authoritative delivery data for this job.
         */
        getInviteRecipient: Mock<IGetAdminInviteRecipientPort['getInviteRecipient']>,
        /**
         * Captures persisted claims used to reproduce the signed proof.
         */
        sign: Mock<ITokenPort<typeof ADMIN_INVITE_TOKEN_TYPE>['sign']>,
        /**
         * Captures the payload and delivery identity sent to the provider.
         */
        sendEmail: Mock<IEmailerPort['sendEmail']>,
        /**
         * Handler with fresh outbound ports for each scenario.
         */
        handler: SendAdminInviteCommandHandler;

    beforeEach(() => {
        getInviteRecipient = vi.fn<IGetAdminInviteRecipientPort['getInviteRecipient']>().mockResolvedValue({
            email: 'invite@example.test',
            name: 'Admin <Name>',
            inviteId: 'invite-1',
            inviteExpiresAt: new Date('2027-01-01T00:00:00.500Z'),
            inviteRevocationVersion: 4,
        });
        sign = vi.fn<ITokenPort<typeof ADMIN_INVITE_TOKEN_TYPE>['sign']>().mockResolvedValue('fixed+/=&token');
        sendEmail = vi.fn<IEmailerPort['sendEmail']>().mockResolvedValue(undefined);
        handler = new SendAdminInviteCommandHandler(
            { getInviteRecipient },
            { sign, verify: () => Promise.reject(new Error('Delivery signs tokens only.')) },
            { sendEmail },
            new ConfigService({ [ENV.ADMIN_INVITE_URL]: 'https://frontend.example.test/activate?source=email' }),
        );
    });

    it('sends a stable message for the same logical delivery on retry', async () => {
        await handler.execute(command);
        await handler.execute(command);

        expect(getInviteRecipient).toHaveBeenNthCalledWith(1, 'admin-1', 'invite-1');
        expect(getInviteRecipient).toHaveBeenNthCalledWith(2, 'admin-1', 'invite-1');
        expect(sign).toHaveBeenNthCalledWith(1, ADMIN_INVITE_TOKEN_TYPE, {
            sub: 'admin-1',
            jti: 'invite-1',
            exp: 1798761600,
            inviteRevocationVersion: 4,
        });
        expect(sign.mock.calls).toHaveLength(2);
        expect(sign.mock.calls[1]).toEqual(sign.mock.calls[0]);
        expect(sendEmail.mock.lastCall?.[0].body).toContain(
            'https://frontend.example.test/activate?source=email&amp;token=fixed%2B%2F%3D%26token',
        );
        expect(sendEmail.mock.calls[0]?.[0]).toMatchObject({
            to: 'invite@example.test',
            subject: 'You have been invited as an administrator',
        });
        expect(sendEmail.mock.calls[0]?.[0].body).toContain('Admin &lt;Name&gt;');
        expect(sendEmail.mock.calls[0]?.[1]).toEqual({ queueName: 'admin-invites', deliveryId: 'invite-1' });
        expect(sendEmail).toHaveBeenCalledTimes(2);
        expect(sendEmail.mock.calls[1]).toEqual(sendEmail.mock.calls[0]);
    });

    it('skips missing delivery state without sending or signing', async () => {
        getInviteRecipient.mockResolvedValue(null);

        await handler.execute(command);

        expect(sendEmail).not.toHaveBeenCalled();
        expect(sign).not.toHaveBeenCalled();
    });

    it('propagates a delivery lookup failure before any signing or sending', async () => {
        const error = new DependencyUnavailableException();
        getInviteRecipient.mockRejectedValueOnce(error);

        await expect(handler.execute(command)).rejects.toBe(error);
        expect(sendEmail).not.toHaveBeenCalled();
        expect(sign).not.toHaveBeenCalled();
    });

    it('propagates signing failures without attempting to send the message', async () => {
        const error = new SystemException('Unable to sign the delivery proof.', {
            context: { class: 'JwtService', method: 'sign' },
        });
        sign.mockRejectedValueOnce(error);

        await expect(handler.execute(command)).rejects.toBe(error);
        expect(sendEmail).not.toHaveBeenCalled();
    });

    it('makes a provider payload conflict terminal and retains its cause', async () => {
        const error = new ResourceConflictException('Provider payload conflict');
        sendEmail.mockRejectedValueOnce(error);

        await expect(handler.execute(command)).rejects.toMatchObject({
            kind: ExceptionKind.TERMINAL_JOB,
            context: { class: SendAdminInviteCommandHandler.name, method: 'execute' },
            cause: error,
        });
    });

    it('propagates a provider outage unchanged for retry', async () => {
        const error = new DependencyUnavailableException();
        sendEmail.mockRejectedValueOnce(error);

        await expect(handler.execute(command)).rejects.toBe(error);
    });
});
