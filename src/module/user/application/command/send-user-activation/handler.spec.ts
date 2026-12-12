/**
 * @file handler.spec.ts
 * @description Verifies stable activation claims, safe activation links, and email delivery outcomes.
 */

import { ConfigService } from '@nestjs/config';
import { ENV } from 'src/core/config';
import type { IEmailerPort } from 'src/core/email';
import type { ITokenPort } from 'src/core/security/token';
import { SendUserActivationCommand } from 'src/module/user/application/command/send-user-activation/command';
import { SendUserActivationCommandHandler } from 'src/module/user/application/command/send-user-activation/handler';
import type { IGetUserActivationRecipientPort } from 'src/module/user/application/query/get-user-activation-recipient/port';
import { USER_ACTIVATION_TOKEN_TYPE } from 'src/module/user/application/user-activation-token';
import { UserJobQueue } from 'src/module/user/domain/job/user-job-queue.enum';
import {
    DependencyUnavailableException,
    ExceptionKind,
    ResourceConflictException,
    SystemException,
} from 'src/shared/exception';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('SendUserActivationCommandHandler', () => {
    /**
     * One logical delivery reused for both original attempts and retries.
     */
    const command = new SendUserActivationCommand('user-1', 'activation-1', UserJobQueue.ACTIVATION);

    let /**
         * Reads authoritative delivery data for this job.
         */
        getActivationRecipient: Mock<IGetUserActivationRecipientPort['getActivationRecipient']>,
        /**
         * Captures persisted claims used to reproduce the signed proof.
         */
        sign: Mock<ITokenPort<typeof USER_ACTIVATION_TOKEN_TYPE>['sign']>,
        /**
         * Captures the payload and delivery identity sent to the provider.
         */
        sendEmail: Mock<IEmailerPort['sendEmail']>,
        /**
         * Handler with fresh outbound ports for each scenario.
         */
        handler: SendUserActivationCommandHandler;

    beforeEach(() => {
        getActivationRecipient = vi.fn<IGetUserActivationRecipientPort['getActivationRecipient']>().mockResolvedValue({
            email: 'user@example.test',
            name: 'User <Name>',
            activationId: command.deliveryId,
            activationExpiresAt: new Date('2027-01-01T00:00:00.500Z'),
            activationRevocationVersion: 4,
        });
        sign = vi.fn<ITokenPort<typeof USER_ACTIVATION_TOKEN_TYPE>['sign']>().mockResolvedValue('fixed+/=&token');
        sendEmail = vi.fn<IEmailerPort['sendEmail']>().mockResolvedValue(undefined);
        handler = new SendUserActivationCommandHandler(
            { getActivationRecipient },
            {
                sign,
                verify: () => Promise.reject(new Error('Delivery signs tokens only.')),
            },
            { sendEmail },
            new ConfigService({ [ENV.USER_ACTIVATION_URL]: 'https://frontend.example.test/activate?source=email' }),
        );
    });

    it('sends a stable message for the same logical delivery on retry', async () => {
        await handler.execute(command);
        await handler.execute(command);

        expect(getActivationRecipient.mock.calls).toEqual([
            [command.id, command.deliveryId],
            [command.id, command.deliveryId],
        ]);
        expect(sign).toHaveBeenNthCalledWith(1, USER_ACTIVATION_TOKEN_TYPE, {
            sub: command.id,
            jti: command.deliveryId,
            exp: 1798761600,
            activationRevocationVersion: 4,
        });
        expect(sign.mock.calls).toHaveLength(2);
        expect(sign.mock.calls[1]).toEqual(sign.mock.calls[0]);
        expect(sendEmail.mock.lastCall?.[0].body).toContain(
            'https://frontend.example.test/activate?source=email&amp;token=fixed%2B%2F%3D%26token',
        );
        expect(sendEmail.mock.calls[0]?.[0]).toMatchObject({
            to: 'user@example.test',
            subject: 'Activate your account',
        });
        expect(sendEmail.mock.calls[0]?.[0].body).toContain('User &lt;Name&gt;');
        expect(sendEmail.mock.calls[0]?.[0].body).toContain('Fri, 01 Jan 2027 00:00:00 GMT');
        expect(sendEmail.mock.calls[0]?.[1]).toEqual({ queueName: command.queueName, deliveryId: command.deliveryId });
        expect(sendEmail).toHaveBeenCalledTimes(2);
        expect(sendEmail.mock.calls[1]).toEqual(sendEmail.mock.calls[0]);
    });

    it('skips missing delivery state without sending or signing', async () => {
        getActivationRecipient.mockResolvedValue(null);

        await handler.execute(command);

        expect(sendEmail).not.toHaveBeenCalled();
        expect(sign).not.toHaveBeenCalled();
    });

    it('propagates a delivery lookup failure before any signing or sending', async () => {
        const error = new DependencyUnavailableException();
        getActivationRecipient.mockRejectedValueOnce(error);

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
            context: { class: SendUserActivationCommandHandler.name, method: 'execute' },
            cause: error,
        });
    });

    it('propagates a provider outage unchanged for retry', async () => {
        const error = new DependencyUnavailableException();
        sendEmail.mockRejectedValueOnce(error);

        await expect(handler.execute(command)).rejects.toBe(error);
    });
});
