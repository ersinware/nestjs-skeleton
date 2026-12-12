/**
 * @file response.interceptor.spec.ts
 * @description Verifies success envelopes and passthrough for bodyless statuses.
 */

import { HttpStatus } from '@nestjs/common';
import { ExecutionContextHost } from '@nestjs/core/helpers/execution-context-host';
import { firstValueFrom, of, throwError } from 'rxjs';
import { ResponseInterceptor } from 'src/core/http/interceptor/response.interceptor';
import { beforeEach, describe, expect, it } from 'vitest';

describe('ResponseInterceptor', () => {
    /**
     * Interceptor created independently for each response.
     */
    let interceptor: ResponseInterceptor;

    beforeEach(() => {
        interceptor = new ResponseInterceptor();
    });

    it.each([HttpStatus.NO_CONTENT, HttpStatus.NOT_MODIFIED])(
        'passes through the handler stream for status %i',
        (statusCode) => {
            const stream = of(undefined);

            expect(
                interceptor.intercept(new ExecutionContextHost([{}, { statusCode }]), { handle: () => stream }),
            ).toBe(stream);
        },
    );

    it.each([{ payload: { id: 1 } }, { payload: [1, 2] }, { payload: false }, { payload: 0 }, { payload: '' }])(
        'preserves $payload inside the response envelope',
        async ({ payload }) => {
            await expect(
                firstValueFrom(
                    interceptor.intercept(new ExecutionContextHost([{}, { statusCode: HttpStatus.OK }]), {
                        handle: () => of(payload),
                    }),
                ),
            ).resolves.toEqual({ data: payload });
        },
    );

    it.each([undefined, null])('envelopes %j as data: null', async (payload) => {
        await expect(
            firstValueFrom(
                interceptor.intercept(new ExecutionContextHost([{}, { statusCode: HttpStatus.OK }]), {
                    handle: () => of(payload),
                }),
            ),
        ).resolves.toEqual({ data: null });
    });

    it('keeps a payloadless 202 Accepted response bodyless', async () => {
        await expect(
            firstValueFrom(
                interceptor.intercept(new ExecutionContextHost([{}, { statusCode: HttpStatus.ACCEPTED }]), {
                    handle: () => of(undefined),
                }),
            ),
        ).resolves.toBeUndefined();
    });

    it('envelopes a 202 Accepted response when a payload is returned', async () => {
        await expect(
            firstValueFrom(
                interceptor.intercept(new ExecutionContextHost([{}, { statusCode: HttpStatus.ACCEPTED }]), {
                    handle: () => of({ id: 'op-1' }),
                }),
            ),
        ).resolves.toEqual({ data: { id: 'op-1' } });
    });

    it('propagates the original handler error', async () => {
        const error = new Error('Handler failed.');

        await expect(
            firstValueFrom(
                interceptor.intercept(new ExecutionContextHost([{}, { statusCode: HttpStatus.OK }]), {
                    handle: () => throwError(() => error),
                }),
            ),
        ).rejects.toBe(error);
    });
});
