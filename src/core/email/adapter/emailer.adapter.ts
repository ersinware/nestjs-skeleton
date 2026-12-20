/**
 * @file emailer.adapter.ts
 * @description Resend adapter for transactional email delivery.
 */

import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Resend } from 'resend';
import { ENV } from 'src/core/config';
import {
    EMAIL_DELIVERY_PAYLOAD_CONFLICT_MESSAGE,
    type EmailDeliveryIdentity,
    type EmailPayload,
    type IEmailerPort,
} from 'src/core/email/port/emailer.port';
import {
    DependencyUnavailableException,
    DependencyUnavailableMessage,
    ResourceConflictException,
    SystemException,
} from 'src/shared/exception';

/**
 * Sends transactional email through Resend with a stable key for each logical delivery.
 */
@Injectable()
export class EmailerAdapter implements IEmailerPort {
    /**
     * Provider client used to deliver transactional emails.
     */
    private readonly resend: Resend;

    /**
     * Formatted sender header (`Name <address>`) used for delivery.
     */
    private readonly from: string;

    /**
     * Creates the provider client and reads required configuration at startup.
     *
     * @param configService Source of the email sender and API credential.
     */
    constructor(configService: ConfigService) {
        this.resend = new Resend(configService.getOrThrow<string>(ENV.EMAIL_API_KEY));
        this.from = `${configService.getOrThrow<string>(ENV.EMAIL_FROM_NAME)} <${configService.getOrThrow<string>(ENV.EMAIL_FROM_ADDRESS)}>`;
    }

    /**
     * Sends an HTML email with a key retained across retries of the same request.
     *
     * @param data The recipient, subject, and body of the email
     * @param delivery The owning queue and stable delivery identity
     */
    async sendEmail(data: EmailPayload, delivery: EmailDeliveryIdentity) {
        const { error } = await this.resend.emails.send(
            {
                from: this.from,
                to: data.to,
                subject: data.subject,
                html: data.body,
            },
            { idempotencyKey: `${delivery.queueName}/${delivery.deliveryId}` },
        );

        if (error) {
            // Match the API's names as strings: its error catalog can precede SDK type updates.
            // A null status is ambiguous: the SDK also uses it for response-decoding failures.
            const errorName = String(error.name);

            if (error.statusCode === 409 && errorName === 'invalid_idempotent_request') {
                throw new ResourceConflictException(EMAIL_DELIVERY_PAYLOAD_CONFLICT_MESSAGE, { cause: error });
            }

            if (
                (error.statusCode === 409 && errorName === 'concurrent_idempotent_requests') ||
                errorName === 'resource_locked' ||
                (error.statusCode === 429 && errorName === 'rate_limit_exceeded') ||
                (error.statusCode !== null &&
                    error.statusCode >= 500 &&
                    error.statusCode < 600 &&
                    ['application_error', 'service_unavailable', 'internal_server_error'].includes(errorName))
            ) {
                throw new DependencyUnavailableException(DependencyUnavailableMessage.DEFAULT, { cause: error });
            }

            throw new SystemException(
                `Email provider request failed: ${errorName} (${error.statusCode ?? 'unknown status'}).`,
                { cause: error, context: { class: this.constructor.name, method: this.sendEmail.name } },
            );
        }
    }
}
