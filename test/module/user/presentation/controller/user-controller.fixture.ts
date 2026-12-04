/**
 * @file user-controller.fixture.ts
 * @description Supplies User accounts, binary avatars, and email proofs for the controller suites.
 */

import { GetObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import { ConfigService } from '@nestjs/config';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import assert from 'node:assert/strict';
import { ENV } from 'src/core/config';
import type { ResponseSingleUploadInitiateDto } from 'src/core/http';
import { TOKEN_S3_CLIENT } from 'src/core/storage/storage-client.token';
import { buildUserPermanentAvatarKey } from 'src/module/user/domain/user-avatar-key.util';
import { user } from 'src/module/user/infrastructure/user.schema';
import type { TestApp } from 'test/shared/test-app';
import { uuidv7 } from 'uuidv7';

/**
 * Binary PNG sent to the signed storage URL.
 */
export const avatarContents = new Uint8Array(
    Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNQzpsFAAHjASwZgD7dAAAAAElFTkSuQmCC',
        'base64',
    ),
);

/**
 * Descriptor bound to uploads of the fixture PNG.
 */
export const avatarDescriptor = { sizeBytes: avatarContents.byteLength, contentType: 'image/png' } as const;

/**
 * Extracts the workflow proof sent by the production email handler.
 *
 * @param html Captured outbound email.
 * @returns The activation or confirmation JWT from the client link.
 */
export function readEmailToken(html: string): string {
    const link = /href="([^"]+)"/u.exec(html)?.[1];
    assert(link);

    const token = new URL(link.replaceAll('&amp;', '&')).searchParams.get('token');
    assert(token);

    return token;
}

/**
 * Sends fixture contents using the exact URL and headers supplied by the signed upload plan.
 *
 * @param uploadRequest Signed request returned by the endpoint.
 * @param body Fixture contents to send to storage.
 * @returns The storage service response.
 */
export function uploadAvatar(
    uploadRequest: Pick<ResponseSingleUploadInitiateDto['request'], 'url' | 'headers'>,
    body: Uint8Array<ArrayBuffer>,
): Promise<Response> {
    return fetch(uploadRequest.url, { method: 'PUT', headers: uploadRequest.headers, body });
}

/**
 * Reads a finalized avatar directly from S3 using the running app's client.
 *
 * @param testApp Application that owns the storage client.
 * @param key Final avatar object key.
 * @returns The object's bytes.
 */
export async function readAvatarBytes(testApp: TestApp, key: string): Promise<Uint8Array> {
    const { Body } = await testApp.get<S3Client>(TOKEN_S3_CLIENT).send(
        new GetObjectCommand({
            Bucket: testApp.get(ConfigService).getOrThrow<string>(ENV.STORAGE_BUCKET),
            Key: key,
        }),
    );
    assert(Body);

    return await Body.transformToByteArray();
}

/**
 * Inserts a scenario-owned user with the state needed by the request.
 *
 * @param database The current scenario's database client.
 * @param overrides Persisted fields needed for this scenario.
 * @returns The committed user row.
 */
export async function seedUser(
    database: NodePgDatabase,
    overrides: Partial<typeof user.$inferInsert> = {},
): Promise<typeof user.$inferSelect> {
    const id = overrides.id ?? uuidv7(),
        [account] = await database
            .insert(user)
            .values({
                id,
                name: 'Test User',
                password: 'fixture-hash',
                avatarKey: buildUserPermanentAvatarKey(id, uuidv7()),
                email: `${id}@example.test`,
                ...overrides,
            })
            .returning();

    assert(account);

    return account;
}
