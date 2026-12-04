/**
 * @file dto-assertion.util.ts
 * @description Validates HTTP response envelopes and DTO payloads against generated OpenAPI component schemas.
 */

import { getSchemaPath } from '@nestjs/swagger';
import type { ClassConstructor } from 'class-transformer';
import type { APIVersion } from 'src/core/config';
import { ErrorDefaultDto } from 'src/core/exception';
import { expectOpenApiSchema } from 'test/shared/openapi-assertion.util';
import { expect } from 'vitest';

/**
 * DTO shape after JSON serialization, including dates within nested objects.
 */
export type Serialized<T> = T extends Date
    ? string
    : T extends object
      ? { readonly [K in keyof T]: Serialized<T[K]> }
      : T;

/**
 * Verifies the success envelope and its object payload.
 *
 * @param body Parsed HTTP response body.
 * @param dtoClass Expected payload DTO.
 * @param version API version when different from the default.
 * @returns The validated data DTO.
 */
export function expectDataDto<T extends object>(
    body: unknown,
    dtoClass: ClassConstructor<T>,
    version?: APIVersion,
): Serialized<T> {
    const data = readEnvelope(body, 'data');
    expectOpenApiSchema(data, getSchemaPath(dtoClass), version);

    return data as Serialized<T>;
}

/**
 * Verifies the success envelope and each element of its array payload.
 *
 * @param body Parsed HTTP response body.
 * @param dtoClass Expected DTO for each item.
 * @param version API version when different from the default.
 * @returns The validated data DTOs.
 */
export function expectDataArrayDto<T extends object>(
    body: unknown,
    dtoClass: ClassConstructor<T>,
    version?: APIVersion,
): readonly Serialized<T>[] {
    const items = readEnvelope(body, 'data'),
        pointer = getSchemaPath(dtoClass);

    expect(Array.isArray(items)).toBe(true);

    for (const item of items as readonly unknown[]) {
        expectOpenApiSchema(item, pointer, version);
    }

    return items as readonly Serialized<T>[];
}

/**
 * Verifies the standard error envelope and payload.
 *
 * @param body Parsed HTTP response body.
 * @param version API version when different from the default.
 * @returns The validated error DTO.
 */
export function expectErrorDto(body: unknown, version?: APIVersion): Serialized<ErrorDefaultDto> {
    const error = readEnvelope(body, 'error');
    expectOpenApiSchema(error, getSchemaPath(ErrorDefaultDto), version);

    return error as Serialized<ErrorDefaultDto>;
}

/**
 * Extracts the only field permitted in a response envelope.
 *
 * @param body Parsed HTTP response body.
 * @param key Expected envelope field.
 * @returns Unvalidated envelope payload.
 */
function readEnvelope(body: unknown, key: 'data' | 'error'): unknown {
    expect(body).toHaveProperty(key);
    expect(Object.keys(body as object)).toStrictEqual([key]);

    return (body as Readonly<Record<string, unknown>>)[key];
}
