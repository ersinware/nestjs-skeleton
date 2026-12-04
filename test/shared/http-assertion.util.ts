/**
 * @file http-assertion.util.ts
 * @description Verifies HTTP response contracts in E2E tests.
 */

import type { APIVersion } from 'src/core/config';
import type { ErrorDefaultDto } from 'src/core/exception';
import type { Response, Test } from 'supertest';
import { expectErrorDto, type Serialized } from 'test/shared/dto-assertion.util';
import { expect } from 'vitest';

/**
 * Verified HTTP error response and its parsed error DTO.
 */
type VerifiedHttpError = {
    /**
     * Supertest HTTP response.
     */
    readonly response: Response;

    /**
     * Validated standard error payload.
     */
    readonly error: Serialized<ErrorDefaultDto>;
};

/**
 * Verifies the HTTP status, headers, and schema of a standard error response.
 *
 * @param operation Request expected to return an error.
 * @param status Expected HTTP status and error DTO status code.
 * @param version API version when different from the default.
 * @returns The verified response and error DTO.
 */
export async function expectHttpErrorResponse(
    operation: Test,
    status: number,
    version?: APIVersion,
): Promise<VerifiedHttpError> {
    const response = await operation
            .expect(status)
            .expect('Cache-Control', 'no-store')
            .expect('Content-Type', /application\/json/u),
        error = expectErrorDto(response.body, version);

    expect(error.statusCode).toBe(status);

    return { response, error };
}

/**
 * Verifies a 429 rate-limited response, including its positive integer `Retry-After` header.
 *
 * @param operation Request expected to be rate limited.
 * @param maxRetryAfterSeconds Optional upper bound for the `Retry-After` header in seconds.
 * @param version API version when different from the default.
 * @returns The verified response and error DTO.
 */
export async function expectRateLimitedResponse(
    operation: Test,
    maxRetryAfterSeconds?: number,
    version?: APIVersion,
): Promise<VerifiedHttpError> {
    const result = await expectHttpErrorResponse(operation, 429, version),
        retryAfter = result.response.headers['retry-after'];

    expect(retryAfter).toMatch(/^[1-9]\d*$/u);

    if (maxRetryAfterSeconds !== undefined) {
        expect(Number(retryAfter)).toBeLessThanOrEqual(maxRetryAfterSeconds);
    }

    return result;
}
