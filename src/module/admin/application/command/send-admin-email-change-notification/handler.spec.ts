/**
 * @file handler.spec.ts
 * @description Verifies repeat-safe delivery to the address stored before an email change.
 */

import type { IEmailerPort } from 'src/core/email';
import { SendAdminEmailChangeNotificationCommand } from 'src/module/admin/application/command/send-admin-email-change-notification/command';
import { SendAdminEmailChangeNotificationCommandHandler } from 'src/module/admin/application/command/send-admin-email-change-notification/handler';
import type { IGetAdminEmailChangeNotificationRecipientPort } from 'src/module/admin/application/query/get-admin-email-change-notification-recipient/port';
import { DependencyUnavailableException, ExceptionKind, ResourceConflictException } from 'src/shared/exception';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('SendAdminEmailChangeNotificationCommandHandler', () => {
    /**
     * One logical delivery reused for both original attempts and retries.
     */
    const command = new SendAdminEmailChangeNotificationCommand('notice-1', 'admin-email-change-notice');

    let /**
         * Reads authoritative delivery data for this job.
         */
        getEmailChangeNotificationRecipient: Mock<
            IGetAdminEmailChangeNotificationRecipientPort['getEmailChangeNotificationRecipient']
        >,
        /**
         * Captures the payload and delivery identity sent to the provider.
         */
        sendEmail: Mock<IEmailerPort['sendEmail']>,
        /**
         * Handler with fresh outbound ports for each scenario.
         */
        handler: SendAdminEmailChangeNotificationCommandHandler;

    beforeEach(() => {
        getEmailChangeNotificationRecipient = vi
            .fn<IGetAdminEmailChangeNotificationRecipientPort['getEmailChangeNotificationRecipient']>()
            .mockResolvedValue({
                previousEmail: 'old@example.test',
                createdAt: new Date('2026-01-02T00:30:00.000+02:00'),
            });
        sendEmail = vi.fn<IEmailerPort['sendEmail']>().mockResolvedValue(undefined);
        handler = new SendAdminEmailChangeNotificationCommandHandler(
            { getEmailChangeNotificationRecipient },
            { sendEmail },
        );
    });

    it('sends a stable message for the same logical delivery on retry', async () => {
        await handler.execute(command);
        await handler.execute(command);

        expect(getEmailChangeNotificationRecipient).toHaveBeenNthCalledWith(1, 'notice-1');
        expect(getEmailChangeNotificationRecipient).toHaveBeenNthCalledWith(2, 'notice-1');
        expect(sendEmail.mock.calls[0]?.[0]).toMatchObject({
            to: 'old@example.test',
            subject: 'Your account email address was changed',
        });
        expect(sendEmail.mock.calls[0]?.[0].body).toContain('January 1, 2026 at 10:30 PM UTC');
        expect(sendEmail.mock.calls[0]?.[1]).toEqual({
            queueName: 'admin-email-change-notice',
            deliveryId: 'notice-1',
        });
        expect(sendEmail).toHaveBeenCalledTimes(2);
        expect(sendEmail.mock.calls[1]).toEqual(sendEmail.mock.calls[0]);
    });

    it('skips missing delivery state without sending', async () => {
        getEmailChangeNotificationRecipient.mockResolvedValue(null);

        await handler.execute(command);

        expect(sendEmail).not.toHaveBeenCalled();
    });

    it('propagates a delivery lookup failure before any send attempt', async () => {
        const error = new DependencyUnavailableException();
        getEmailChangeNotificationRecipient.mockRejectedValueOnce(error);

        await expect(handler.execute(command)).rejects.toBe(error);

        expect(sendEmail).not.toHaveBeenCalled();
    });

    it('makes a provider payload conflict terminal and retains its cause', async () => {
        const error = new ResourceConflictException('Provider payload conflict');
        sendEmail.mockRejectedValueOnce(error);

        await expect(handler.execute(command)).rejects.toMatchObject({
            kind: ExceptionKind.TERMINAL_JOB,
            context: { class: SendAdminEmailChangeNotificationCommandHandler.name, method: 'execute' },
            cause: error,
        });
    });

    it('propagates a provider outage unchanged for retry', async () => {
        const error = new DependencyUnavailableException();
        sendEmail.mockRejectedValueOnce(error);

        await expect(handler.execute(command)).rejects.toBe(error);
    });
});
