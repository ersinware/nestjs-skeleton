/**
 * @file handler.spec.ts
 * @description Verifies stable refresh-reuse notices and provider failure handling.
 */

import type { IEmailerPort } from 'src/core/email';
import { SendAdminRefreshReuseNoticeCommand } from 'src/module/admin/application/command/send-admin-refresh-reuse-notice/command';
import { SendAdminRefreshReuseNoticeCommandHandler } from 'src/module/admin/application/command/send-admin-refresh-reuse-notice/handler';
import { DependencyUnavailableException, ExceptionKind, ResourceConflictException } from 'src/shared/exception';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('SendAdminRefreshReuseNoticeCommandHandler', () => {
    /**
     * One logical delivery reused for both original attempts and retries.
     */
    const command = new SendAdminRefreshReuseNoticeCommand(
        'notice-1',
        'admin-refresh-reuse-notice',
        'captured@example.test',
        'Admin <Name>',
    );

    let /**
         * Captures the payload and delivery identity sent to the provider.
         */
        sendEmail: Mock<IEmailerPort['sendEmail']>,
        /**
         * Handler with fresh outbound ports for each scenario.
         */
        handler: SendAdminRefreshReuseNoticeCommandHandler;

    beforeEach(() => {
        sendEmail = vi.fn<IEmailerPort['sendEmail']>().mockResolvedValue(undefined);
        handler = new SendAdminRefreshReuseNoticeCommandHandler({ sendEmail });
    });

    it('sends a stable message for the same logical delivery on retry', async () => {
        await handler.execute(command);
        await handler.execute(command);

        expect(sendEmail.mock.calls[0]?.[0]).toMatchObject({
            to: 'captured@example.test',
            subject: 'Security alert: you were signed out of all devices',
        });
        expect(sendEmail.mock.calls[0]?.[0].body).toContain('Admin &lt;Name&gt;');
        expect(sendEmail.mock.calls[0]?.[1]).toEqual({
            queueName: 'admin-refresh-reuse-notice',
            deliveryId: 'notice-1',
        });
        expect(sendEmail).toHaveBeenCalledTimes(2);
        expect(sendEmail.mock.calls[1]).toEqual(sendEmail.mock.calls[0]);
    });

    it('makes a provider payload conflict terminal and retains its cause', async () => {
        const error = new ResourceConflictException('Provider payload conflict');
        sendEmail.mockRejectedValueOnce(error);

        await expect(handler.execute(command)).rejects.toMatchObject({
            kind: ExceptionKind.TERMINAL_JOB,
            context: { class: SendAdminRefreshReuseNoticeCommandHandler.name, method: 'execute' },
            cause: error,
        });
    });

    it('propagates a provider outage unchanged for retry', async () => {
        const error = new DependencyUnavailableException();
        sendEmail.mockRejectedValueOnce(error);

        await expect(handler.execute(command)).rejects.toBe(error);
    });
});
