/**
 * @file handler.spec.ts
 * @description Verifies stable confirmation claims, captured recipient names, and email delivery outcomes.
 */

import { ConfigService } from '@nestjs/config';
import { ENV } from 'src/core/config';
import type { IEmailerPort } from 'src/core/email';
import { EMAIL_CONFIRMATION_TOKEN_TYPE } from 'src/core/security/email-change';
import type { ITokenPort } from 'src/core/security/token';
import { SendUserEmailConfirmationCommand } from 'src/module/user/application/command/send-user-email-confirmation/command';
import { SendUserEmailConfirmationCommandHandler } from 'src/module/user/application/command/send-user-email-confirmation/handler';
import type { IGetUserEmailConfirmationRecipientPort } from 'src/module/user/application/query/get-user-email-confirmation-recipient/port';
import { PrincipalType } from 'src/shared/domain/principal';
import {
    DependencyUnavailableException,
    ExceptionKind,
    ResourceConflictException,
    SystemException,
} from 'src/shared/exception';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('SendUserEmailConfirmationCommandHandler', () => {
    const /**
         * One logical delivery reused for both original attempts and retries.
         */
        command = new SendUserEmailConfirmationCommand(
            'user-1',
            'request-1',
            'user-email-confirmation',
            'Captured <Name>',
        ),
        /**
         * Claims and destination stored for the pending request.
         */
        recipient = {
            name: 'Current name',
            pendingEmail: 'new@example.test',
            pendingEmailRequestId: 'request-1',
            pendingEmailExpiresAt: new Date('2027-01-01T00:00:00.500Z'),
            pendingEmailRevocationVersion: 3,
        } as const;

    let /**
         * Reads authoritative delivery data for this job.
         */
        getEmailConfirmationRecipient: Mock<IGetUserEmailConfirmationRecipientPort['getEmailConfirmationRecipient']>,
        /**
         * Captures persisted claims used to reproduce the signed proof.
         */
        sign: Mock<ITokenPort<typeof EMAIL_CONFIRMATION_TOKEN_TYPE>['sign']>,
        /**
         * Captures the payload and delivery identity sent to the provider.
         */
        sendEmail: Mock<IEmailerPort['sendEmail']>,
        /**
         * Handler with fresh outbound ports for each scenario.
         */
        handler: SendUserEmailConfirmationCommandHandler;

    beforeEach(() => {
        getEmailConfirmationRecipient = vi
            .fn<IGetUserEmailConfirmationRecipientPort['getEmailConfirmationRecipient']>()
            .mockResolvedValue(recipient);
        sign = vi.fn<ITokenPort<typeof EMAIL_CONFIRMATION_TOKEN_TYPE>['sign']>().mockResolvedValue('fixed+/=&token');
        sendEmail = vi.fn<IEmailerPort['sendEmail']>().mockResolvedValue(undefined);
        handler = new SendUserEmailConfirmationCommandHandler(
            { getEmailConfirmationRecipient },
            {
                sign,
                verify: () => Promise.reject(new Error('Delivery signs tokens only.')),
            },
            { sendEmail },
            new ConfigService({ [ENV.USER_EMAIL_CONFIRM_URL]: 'https://frontend.example.test/confirm?source=email' }),
        );
    });

    it('sends a stable message for the same logical delivery on retry', async () => {
        await handler.execute(command);

        getEmailConfirmationRecipient.mockResolvedValue({
            ...recipient,
            name: 'Current changed name',
        });
        await handler.execute(command);

        expect(getEmailConfirmationRecipient).toHaveBeenNthCalledWith(1, 'user-1', 'request-1');
        expect(getEmailConfirmationRecipient).toHaveBeenNthCalledWith(2, 'user-1', 'request-1');
        expect(sign).toHaveBeenNthCalledWith(1, EMAIL_CONFIRMATION_TOKEN_TYPE, {
            sub: 'user-1',
            principalType: PrincipalType.USER,
            jti: 'request-1',
            exp: 1798761600,
            emailRevocationVersion: 3,
        });
        expect(sign.mock.calls).toHaveLength(2);
        expect(sign.mock.calls[1]).toEqual(sign.mock.calls[0]);
        expect(sendEmail.mock.lastCall?.[0].body).toContain(
            'https://frontend.example.test/confirm?source=email&amp;token=fixed%2B%2F%3D%26token',
        );
        expect(sendEmail.mock.calls[0]?.[0]).toMatchObject({
            to: 'new@example.test',
            subject: 'Confirm your new email address',
        });
        expect(sendEmail.mock.calls[0]?.[0].body).toContain('Captured &lt;Name&gt;');
        expect(sendEmail.mock.calls[0]?.[1]).toEqual({
            queueName: 'user-email-confirmation',
            deliveryId: 'request-1',
        });
        expect(sendEmail).toHaveBeenCalledTimes(2);
        expect(sendEmail.mock.calls[1]).toEqual(sendEmail.mock.calls[0]);
    });

    it('skips missing delivery state without sending or signing', async () => {
        getEmailConfirmationRecipient.mockResolvedValue(null);

        await handler.execute(command);

        expect(sendEmail).not.toHaveBeenCalled();
        expect(sign).not.toHaveBeenCalled();
    });

    it('propagates a delivery lookup failure before any signing or sending', async () => {
        const error = new DependencyUnavailableException();
        getEmailConfirmationRecipient.mockRejectedValueOnce(error);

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
            context: { class: SendUserEmailConfirmationCommandHandler.name, method: 'execute' },
            cause: error,
        });
    });

    it('propagates a provider outage unchanged for retry', async () => {
        const error = new DependencyUnavailableException();
        sendEmail.mockRejectedValueOnce(error);

        await expect(handler.execute(command)).rejects.toBe(error);
    });
});
