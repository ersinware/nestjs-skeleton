/**
 * @file s3-storage.adapter.e2e-spec.ts
 * @description Verifies the production storage port against the S3-compatible provider used in CI.
 */

import { GetObjectCommand, HeadObjectCommand, type HeadObjectCommandOutput, type S3Client } from '@aws-sdk/client-s3';
import { ConfigService } from '@nestjs/config';
import type { TestingModule } from '@nestjs/testing';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { ENV } from 'src/core/config';
import {
    MULTIPART_PART_SIZE_BYTES,
    StorageModule,
    TOKEN_STORAGE_PORT,
    type IStoragePort,
    type StorageCompleteMultipartRequest,
    type StorageSignedRequest,
    type StorageUploadPlan,
} from 'src/core/storage';
import { TOKEN_S3_CLIENT } from 'src/core/storage/storage-client.token';
import { ExceptionKind } from 'src/shared/exception';
import { putAndDropResponse, runWithDroppedS3Responses } from 'test/core/storage/adapter/storage-response-loss.fixture';
import { TestCleaner } from 'test/shared/cleanup/test.cleaner';
import { createTestConfigModule, createTestModule } from 'test/shared/test-module';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

describe('S3StorageAdapter through the storage port', { timeout: 30_000 }, () => {
    TestCleaner.registerForSuite();

    let /**
         * Production storage module owned by the scenario.
         */
        module: TestingModule,
        /**
         * Public port under test.
         */
        storagePort: IStoragePort;

    /**
     * Requests a single signed PUT for a scenario-owned key.
     *
     * @param key Object key chosen by the scenario.
     * @param sizeBytes Caller-declared size.
     * @returns The signed request used by the HTTP client.
     */
    async function signSingleUpload(key: string, sizeBytes: number): Promise<StorageSignedRequest> {
        const plan = await storagePort.initiateUpload({
            key,
            sizeBytes,
            contentType: 'image/png',
            cache: { visibility: 'no-store' },
            deadline: new Date(Date.now() + 300_000),
        });

        assert(plan.mode === 'single');

        return plan.request;
    }

    /**
     * Reads provider metadata independently of the storage port.
     *
     * @param key Object key to inspect.
     * @returns Metadata returned by S3.
     */
    function readObjectMetadata(key: string): Promise<HeadObjectCommandOutput> {
        return module.get<S3Client>(TOKEN_S3_CLIENT).send(
            new HeadObjectCommand({
                Bucket: module.get(ConfigService).getOrThrow<string>(ENV.STORAGE_BUCKET),
                Key: key,
            }),
        );
    }

    /**
     * Reads committed bytes through S3 independently of the storage port.
     *
     * @param key Object key to read.
     * @returns The bytes returned by the provider.
     */
    async function readObjectBytes(key: string): Promise<Buffer> {
        const { Body } = await module.get<S3Client>(TOKEN_S3_CLIENT).send(
            new GetObjectCommand({
                Bucket: module.get(ConfigService).getOrThrow<string>(ENV.STORAGE_BUCKET),
                Key: key,
            }),
        );

        assert(Body, 'Expected an object body');

        return Buffer.from(await Body.transformToByteArray());
    }

    beforeEach(async () => {
        module = await createTestModule({ imports: [createTestConfigModule(), StorageModule], init: false });
        storagePort = module.get<IStoragePort>(TOKEN_STORAGE_PORT);
    });

    afterEach(async () => {
        await module?.close();
    });

    describe('single PUT', () => {
        /**
         * Client bytes stored under the scenario's signed key.
         */
        const body = Buffer.from('single upload bytes');

        it('preserves the first object when the signed URL is reused', async () => {
            const key = randomUUID(),
                signed = await signSingleUpload(key, body.length),
                first = await fetch(signed.url, { method: 'PUT', headers: signed.headers, body });

            await first.arrayBuffer();

            expect(first.status).toBe(200);

            const etag = first.headers.get('etag');

            expect(etag).toBeTruthy();

            const retry = await fetch(signed.url, {
                method: 'PUT',
                headers: signed.headers,
                body: Buffer.from('attempted overwrite'),
            });

            expect(await retry.text()).toContain('PreconditionFailed');
            expect(retry.status).toBe(412);
            await expect(storagePort.headObject(key)).resolves.toStrictEqual({
                sizeBytes: body.length,
                etag,
                contentType: 'image/png',
            });
            expect((await readObjectMetadata(key)).CacheControl).toBe('no-store');
            expect(await readObjectBytes(key)).toStrictEqual(body);
        });

        it('stores exactly one of two concurrent PUTs to an absent key', async () => {
            const key = randomUUID(),
                signed = await signSingleUpload(key, body.length),
                results = await Promise.allSettled(
                    [body, Buffer.from('competing upload')].map(async (bytes) => {
                        const response = await fetch(signed.url, {
                            method: 'PUT',
                            headers: signed.headers,
                            body: bytes,
                        });

                        await response.arrayBuffer();

                        return { status: response.status, bytes };
                    }),
                ),
                responses = results.filter((result) => result.status === 'fulfilled').map((result) => result.value);

            expect(responses.map(({ status }) => status).sort()).toStrictEqual([200, 412]);

            const winner = responses.find(({ status }) => status === 200);

            assert(winner, 'Expected one accepted PUT');

            expect(await readObjectBytes(key)).toStrictEqual(winner.bytes);
        });

        it.each([
            ['content-type', 'missing'],
            ['content-type', 'changed'],
            ['cache-control', 'missing'],
            ['cache-control', 'changed'],
            ['if-none-match', 'missing'],
            ['if-none-match', 'changed'],
        ])('rejects a signed %s header when it is %s', async (header, modification) => {
            const key = randomUUID(),
                signed = await signSingleUpload(key, body.length),
                headers = new Headers(signed.headers);

            if (modification === 'missing') {
                headers.delete(header);
            } else {
                headers.set(header, 'changed');
            }

            const response = await fetch(signed.url, { method: 'PUT', headers, body });

            expect(await response.text()).toContain('SignatureDoesNotMatch');
            expect(response.status).toBe(403);
            await expect(storagePort.headObject(key)).rejects.toHaveProperty('kind', ExceptionKind.RESOURCE_NOT_FOUND);
        });

        it('returns the stored size and ETag after an accepted PUT response is lost', async () => {
            const key = randomUUID();

            await putAndDropResponse(await signSingleUpload(key, 1), body);

            const object = await storagePort.headObject(key);

            expect(object).toMatchObject({
                sizeBytes: body.length,
                contentType: 'image/png',
            });
            expect(object.etag).toMatch(/^".+"$/u);
            expect(await readObjectBytes(key)).toStrictEqual(body);
        });

        it('allows browser preflight for the signed headers and exposes the upload ETag', async () => {
            const origin = 'http://localhost:3000',
                signed = await signSingleUpload(randomUUID(), body.length),
                preflight = await fetch(signed.url, {
                    method: 'OPTIONS',
                    headers: {
                        origin,
                        'access-control-request-method': 'PUT',
                        'access-control-request-headers': Object.keys(signed.headers).join(','),
                    },
                });

            await preflight.arrayBuffer();

            expect(preflight.ok).toBe(true);
            expect(['*', origin]).toContain(preflight.headers.get('access-control-allow-origin'));
            expect(preflight.headers.get('access-control-allow-methods')).toContain('PUT');

            const allowedHeaders = preflight.headers.get('access-control-allow-headers')?.toLowerCase().split(/,\s*/u);

            for (const header of Object.keys(signed.headers)) {
                expect(allowedHeaders?.some((allowed) => allowed === '*' || allowed === header)).toBe(true);
            }

            const response = await fetch(signed.url, { method: 'PUT', headers: { ...signed.headers, origin }, body });

            await response.arrayBuffer();

            expect(response.status).toBe(200);
            expect(['*', origin]).toContain(response.headers.get('access-control-allow-origin'));
            expect(response.headers.get('access-control-expose-headers')?.toLowerCase()).toContain('etag');
            expect(response.headers.get('etag')).toBeTruthy();
        });
    });

    describe('multipart upload', () => {
        /**
         * Signed requests and part geometry returned for a multipart upload.
         */
        type MultipartUploadPlan = Extract<StorageUploadPlan, { mode: 'multipart' }>;

        /**
         * A three-part payload with distinct data and a shorter final part.
         */
        const body = Buffer.concat([
            Buffer.alloc(MULTIPART_PART_SIZE_BYTES, 97),
            Buffer.alloc(MULTIPART_PART_SIZE_BYTES, 98),
            Buffer.alloc(1024 * 1024, 99),
        ]);

        /**
         * Requests a multipart plan for the given key.
         *
         * @param key Object key chosen by the scenario.
         * @returns The signed multipart plan.
         */
        async function signMultipartUpload(key: string): Promise<MultipartUploadPlan> {
            const plan = await storagePort.initiateUpload({
                key,
                sizeBytes: body.length,
                contentType: 'application/octet-stream',
                cache: { visibility: 'no-store' },
                deadline: new Date(Date.now() + 300_000),
            });

            assert(plan.mode === 'multipart');

            return plan;
        }

        /**
         * Sends part slices in order and preserves the provider's opaque ETags.
         *
         * @param key Object key chosen by the scenario.
         * @param plan Signed instructions returned by the storage port.
         * @param bytes Body associated with the signed part lengths.
         * @returns The client-observed completion manifest.
         */
        async function uploadParts(
            key: string,
            plan: MultipartUploadPlan,
            bytes = body,
        ): Promise<StorageCompleteMultipartRequest> {
            const parts = [];

            for (const { partNumber, request } of plan.parts) {
                const start = (partNumber - 1) * plan.partSizeBytes,
                    response = await fetch(request.url, {
                        method: 'PUT',
                        headers: request.headers,
                        body: bytes.subarray(start, start + plan.partSizeBytes),
                    });

                await response.arrayBuffer();

                expect(response.status).toBe(200);

                const etag = response.headers.get('etag');
                assert(etag, 'Expected a part ETag');

                parts.push({ partNumber, etag });
            }

            return { key, uploadId: plan.uploadId, partCount: plan.partCount, parts };
        }

        it('publishes the ordered bytes and metadata, then preserves the object on abort', async () => {
            const key = randomUUID(),
                manifest = await uploadParts(key, await signMultipartUpload(key));

            await expect(storagePort.headObject(key)).rejects.toHaveProperty('kind', ExceptionKind.RESOURCE_NOT_FOUND);

            await storagePort.completeMultipart(manifest);

            const object = await storagePort.headObject(key);

            expect(object).toMatchObject({ sizeBytes: body.length, contentType: 'application/octet-stream' });
            expect((await readObjectMetadata(key)).CacheControl).toBe('no-store');
            expect((await readObjectBytes(key)).equals(body)).toBe(true);

            await storagePort.abortMultipart(manifest);

            await expect(storagePort.headObject(key)).resolves.toStrictEqual(object);
        });

        it.each([
            { partNumber: 1, change: -1, description: 'short non-final part' },
            { partNumber: 3, change: 1, description: 'oversized final part' },
        ])('rejects a $description at the signature boundary', async ({ partNumber, change }) => {
            const key = randomUUID(),
                { partSizeBytes, parts } = await signMultipartUpload(key),
                signedPart = parts.find((part) => part.partNumber === partNumber);

            assert(signedPart, 'Expected the signed part');

            const response = await fetch(signedPart.request.url, {
                method: 'PUT',
                headers: signedPart.request.headers,
                body: body.subarray(
                    0,
                    Math.min(partSizeBytes, body.length - (partNumber - 1) * partSizeBytes) + change,
                ),
            });

            expect(await response.text()).toContain('SignatureDoesNotMatch');
            expect(response.status).toBe(403);
            await expect(storagePort.headObject(key)).rejects.toHaveProperty('kind', ExceptionKind.RESOURCE_NOT_FOUND);
        });

        it('rejects a provider-invalid part ETag without publishing the object', async () => {
            const key = randomUUID(),
                manifest = await uploadParts(key, await signMultipartUpload(key));

            await expect(
                storagePort.completeMultipart({
                    ...manifest,
                    parts: manifest.parts.map((part) =>
                        part.partNumber === 1 ? { ...part, etag: '"wrong-etag"' } : part,
                    ),
                }),
            ).rejects.toHaveProperty('kind', ExceptionKind.INVALID_INPUT);
            await expect(storagePort.headObject(key)).rejects.toHaveProperty('kind', ExceptionKind.RESOURCE_NOT_FOUND);

            await storagePort.completeMultipart(manifest);

            expect((await readObjectBytes(key)).equals(body)).toBe(true);
        });

        it('cannot publish a multipart upload whose parts never reached storage', async () => {
            const key = randomUUID(),
                plan = await signMultipartUpload(key);

            await expect(
                storagePort.completeMultipart({
                    key,
                    uploadId: plan.uploadId,
                    partCount: plan.partCount,
                    parts: plan.parts.map(({ partNumber }) => ({ partNumber, etag: '"missing-part"' })),
                }),
            ).rejects.toHaveProperty('kind', ExceptionKind.RESOURCE_NOT_FOUND);
            await expect(storagePort.headObject(key)).rejects.toHaveProperty('kind', ExceptionKind.RESOURCE_NOT_FOUND);
        });

        it('refuses completion against an occupied key and preserves its bytes', async () => {
            const key = randomUUID(),
                existingBytes = Buffer.from('existing object'),
                signed = await signSingleUpload(key, existingBytes.length),
                response = await fetch(signed.url, { method: 'PUT', headers: signed.headers, body: existingBytes });

            await response.arrayBuffer();

            expect(response.status).toBe(200);

            const manifest = await uploadParts(key, await signMultipartUpload(key));

            await expect(storagePort.completeMultipart(manifest)).rejects.toMatchObject({
                kind: ExceptionKind.RESOURCE_CONFLICT,
                cause: { $metadata: { httpStatusCode: 412 } },
            });
            expect(await readObjectBytes(key)).toStrictEqual(existingBytes);
        });

        // SeaweedFS 4.48 can accept both concurrent completions. This assertion needs an isolated AWS S3 target.
        it.skip('allows only one winner when two multipart uploads complete for the same absent key', async () => {
            const key = randomUUID(),
                first = await uploadParts(key, await signMultipartUpload(key)),
                competingBytes = Buffer.alloc(body.length, 100),
                second = await uploadParts(key, await signMultipartUpload(key), competingBytes),
                results = await Promise.allSettled([
                    storagePort.completeMultipart(first),
                    storagePort.completeMultipart(second),
                ]);

            expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);

            const rejection = results.find((result) => result.status === 'rejected');

            expect(rejection?.reason).toHaveProperty('kind', ExceptionKind.RESOURCE_CONFLICT);
            expect(
                (await readObjectBytes(key)).equals(results[0]?.status === 'fulfilled' ? body : competingBytes),
            ).toBe(true);
        });

        it('discards unfinished parts on abort and refuses later completion', async () => {
            const key = randomUUID(),
                manifest = await uploadParts(key, await signMultipartUpload(key));

            await storagePort.abortMultipart(manifest);

            await expect(storagePort.completeMultipart(manifest)).rejects.toHaveProperty(
                'kind',
                ExceptionKind.RESOURCE_NOT_FOUND,
            );
            await expect(storagePort.headObject(key)).rejects.toHaveProperty('kind', ExceptionKind.RESOURCE_NOT_FOUND);
        });

        it('accepts a repeated part after response loss and completes with the retry ETag', async () => {
            const key = randomUUID(),
                plan = await signMultipartUpload(key),
                firstPart = plan.parts[0];

            assert(firstPart, 'Expected a first part');

            await putAndDropResponse(firstPart.request, body.subarray(0, plan.partSizeBytes));
            await storagePort.completeMultipart(await uploadParts(key, plan));

            expect((await readObjectBytes(key)).equals(body)).toBe(true);
        });

        it('leaves the completed object readable after the completion response is lost', async () => {
            const key = randomUUID(),
                manifest = await uploadParts(key, await signMultipartUpload(key));

            await runWithDroppedS3Responses(module.get<S3Client>(TOKEN_S3_CLIENT), async () => {
                await expect(storagePort.completeMultipart(manifest)).rejects.toHaveProperty(
                    'kind',
                    ExceptionKind.DEPENDENCY_UNAVAILABLE,
                );
            });

            await expect(storagePort.headObject(key)).resolves.toMatchObject({ sizeBytes: body.length });
            expect((await readObjectBytes(key)).equals(body)).toBe(true);
        });
    });

    describe('copy and delete', () => {
        /**
         * Writes a source or destination fixture through the provider.
         *
         * @param key Object key chosen by the scenario.
         * @param body Object bytes used for independent comparison.
         * @returns The ETag returned by the provider.
         */
        async function uploadObject(key: string, body: Buffer<ArrayBuffer>): Promise<string> {
            const signed = await signSingleUpload(key, body.length),
                response = await fetch(signed.url, { method: 'PUT', headers: signed.headers, body });

            await response.arrayBuffer();

            expect(response.status).toBe(200);

            const etag = response.headers.get('etag');
            assert(etag, 'Expected an object ETag');

            return etag;
        }

        it('copies the source bytes under an encoded key and replaces only the destination metadata', async () => {
            const sourceKey = `pending/${randomUUID()} #1.png`,
                body = Buffer.from('object copy bytes'),
                sourceEtag = await uploadObject(sourceKey, body),
                destinationKey = randomUUID();

            await storagePort.copyObject({
                sourceKey,
                destinationKey,
                sourceEtag,
                contentType: 'image/webp',
                cache: { visibility: 'public', maxAgeSeconds: 60, sharedMaxAgeSeconds: 120, immutable: true },
            });

            await expect(readObjectMetadata(sourceKey)).resolves.toMatchObject({
                ETag: sourceEtag,
                ContentType: 'image/png',
                CacheControl: 'no-store',
            });
            await expect(readObjectMetadata(destinationKey)).resolves.toMatchObject({
                ContentType: 'image/webp',
                CacheControl: 'public, max-age=60, s-maxage=120, immutable',
            });
            expect(await readObjectBytes(sourceKey)).toStrictEqual(body);
            expect(await readObjectBytes(destinationKey)).toStrictEqual(body);
        });

        it('rejects a stale source ETag without publishing a destination', async () => {
            const sourceKey = randomUUID(),
                body = Buffer.from('current source');

            await uploadObject(sourceKey, body);

            const destinationKey = randomUUID();

            await expect(
                storagePort.copyObject({
                    sourceKey,
                    destinationKey,
                    sourceEtag: '"stale-etag"',
                    contentType: 'image/png',
                    cache: { visibility: 'no-store' },
                }),
            ).rejects.toHaveProperty('kind', ExceptionKind.RESOURCE_CONFLICT);
            await expect(storagePort.headObject(destinationKey)).rejects.toHaveProperty(
                'kind',
                ExceptionKind.RESOURCE_NOT_FOUND,
            );
            expect(await readObjectBytes(sourceKey)).toStrictEqual(body);
        });

        it('rejects an occupied copy destination without overwriting it', async () => {
            const sourceKey = randomUUID(),
                sourceEtag = await uploadObject(sourceKey, Buffer.from('source')),
                destinationKey = randomUUID(),
                existingBytes = Buffer.from('existing destination');

            await uploadObject(destinationKey, existingBytes);

            await expect(
                storagePort.copyObject({
                    sourceKey,
                    destinationKey,
                    sourceEtag,
                    contentType: 'image/png',
                    cache: { visibility: 'no-store' },
                }),
            ).rejects.toHaveProperty('kind', ExceptionKind.RESOURCE_CONFLICT);
            expect(await readObjectBytes(destinationKey)).toStrictEqual(existingBytes);
        });

        it('deletes an existing object and treats repeated deletion as success', async () => {
            const key = randomUUID();

            await uploadObject(key, Buffer.from('object to delete'));
            await storagePort.deleteObject(key);
            await storagePort.deleteObject(key);

            await expect(storagePort.headObject(key)).rejects.toHaveProperty('kind', ExceptionKind.RESOURCE_NOT_FOUND);
        });
    });
});
