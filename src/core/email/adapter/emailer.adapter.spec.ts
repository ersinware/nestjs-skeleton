/**
 * @file emailer.adapter.spec.ts
 * @description Verifies the requests and failure translations of the Resend email adapter.
 */

import { ConfigService } from '@nestjs/config';
import { ENV } from 'src/core/config';
import { EmailerAdapter } from 'src/core/email/adapter/emailer.adapter';
import type { EmailDeliveryIdentity, EmailPayload } from 'src/core/email/port/emailer.port';
import { ExceptionKind } from 'src/shared/exception';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('EmailerAdapter', () => {
    const /**
         * A valid email that can be retried under the same delivery identity.
         */
        payload: EmailPayload = {
            to: 'recipient@example.com',
            subject: 'Account notification',
            body: '<p>Hello</p>',
        },
        /**
         * Logical delivery identity retained across attempts.
         */
        delivery: EmailDeliveryIdentity = {
            queueName: 'user-activation',
            deliveryId: '01960000-0000-7000-8000-000000000011',
        },
        /**
         * Provider key already associated with this logical delivery.
         */
        expectedKey = 'user-activation/01960000-0000-7000-8000-000000000011';

    let /**
         * Intercepts requests at the SDK's HTTP boundary.
         */
        fetchMock: Mock<typeof fetch>,
        /**
         * Adapter created for each test with a configured sender and credential.
         */
        adapter: EmailerAdapter;

    beforeEach(() => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        fetchMock = vi.fn<typeof fetch>().mockImplementation(() => Promise.resolve(Response.json({ id: 'email-id' })));
        vi.stubGlobal('fetch', fetchMock);
        adapter = new EmailerAdapter(
            new ConfigService({
                [ENV.EMAIL_API_KEY]: 're_test_key',
                [ENV.EMAIL_FROM_NAME]: 'Account Support',
                [ENV.EMAIL_FROM_ADDRESS]: 'sender@example.com',
            }),
        );
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    describe('delivery requests', () => {
        it('sends the configured request with the same payload and provider key on retry', async () => {
            await expect(adapter.sendEmail(payload, delivery)).resolves.toBeUndefined();
            await expect(adapter.sendEmail(payload, delivery)).resolves.toBeUndefined();

            const requests = await Promise.all(
                    fetchMock.mock.calls.map(async ([input, options]) => {
                        const request = new Request(input, options),
                            body: unknown = await request.json();

                        return {
                            url: request.url,
                            method: request.method,
                            authorization: request.headers.get('Authorization'),
                            key: request.headers.get('Idempotency-Key'),
                            body,
                        };
                    }),
                ),
                expectedRequest = {
                    url: 'https://api.resend.com/emails',
                    method: 'POST',
                    authorization: 'Bearer re_test_key',
                    key: expectedKey,
                    body: {
                        from: 'Account Support <sender@example.com>',
                        to: payload.to,
                        subject: payload.subject,
                        html: payload.body,
                    },
                } as const;

            expect(requests).toStrictEqual([expectedRequest, expectedRequest]);
        });

        it.each([
            [{ queueName: 'admin-invite' }, 'admin-invite/01960000-0000-7000-8000-000000000011'],
            [
                { deliveryId: '01960000-0000-7000-8000-000000000012' },
                'user-activation/01960000-0000-7000-8000-000000000012',
            ],
        ] as const)('scopes the provider key to the logical delivery when overriding %j', async (override, key) => {
            await adapter.sendEmail(payload, { ...delivery, ...override });

            expect(
                fetchMock.mock.calls.map(([, options]) => new Headers(options?.headers).get('Idempotency-Key')),
            ).toEqual([key]);
        });
    });

    describe('provider failures', () => {
        it('keeps the delivery key on payload drift and exposes the provider conflict', async () => {
            const error = { name: 'invalid_idempotent_request', message: 'Payload changed', statusCode: 409 } as const;

            await adapter.sendEmail(payload, delivery);
            fetchMock.mockResolvedValueOnce(Response.json(error, { status: 409 }));

            await expect(adapter.sendEmail({ ...payload, subject: 'Changed subject' }, delivery)).rejects.toMatchObject(
                {
                    kind: ExceptionKind.RESOURCE_CONFLICT,
                    cause: error,
                },
            );
            expect(
                fetchMock.mock.calls.map(([, options]) => new Headers(options?.headers).get('Idempotency-Key')),
            ).toEqual([expectedKey, expectedKey]);
        });

        it.each([
            ['concurrent_idempotent_requests', 409],
            ['resource_locked', 423],
            ['rate_limit_exceeded', 429],
            ['application_error', 500],
            ['service_unavailable', 503],
            ['internal_server_error', 502],
        ])('classifies %s (%i) as dependency unavailable', async (name, statusCode) => {
            const error = { name, message: 'Temporary delivery failure', statusCode } as const;
            fetchMock.mockResolvedValueOnce(Response.json(error, { status: statusCode }));

            await expect(adapter.sendEmail(payload, delivery)).rejects.toMatchObject({
                kind: ExceptionKind.DEPENDENCY_UNAVAILABLE,
                cause: error,
            });
        });

        it.each([
            ['validation_error', 422],
            ['monthly_quota_exceeded', 429],
            ['invalid_idempotent_request', 422],
            ['concurrent_idempotent_requests', 422],
            ['rate_limit_exceeded', 422],
            ['application_error', 400],
            ['unknown_provider_error', 503],
        ])('preserves %s (%i) as a system failure', async (name, statusCode) => {
            const error = { name, message: 'Delivery failed', statusCode } as const;
            fetchMock.mockResolvedValueOnce(Response.json(error, { status: statusCode }));

            await expect(adapter.sendEmail(payload, delivery)).rejects.toMatchObject({
                kind: ExceptionKind.SYSTEM,
                cause: error,
            });
        });

        it('preserves a network failure with no provider status as a system failure', async () => {
            fetchMock.mockRejectedValueOnce(new TypeError('Network unavailable'));

            await expect(adapter.sendEmail(payload, delivery)).rejects.toMatchObject({
                kind: ExceptionKind.SYSTEM,
                cause: { name: 'application_error', statusCode: null },
            });
        });
    });
});
