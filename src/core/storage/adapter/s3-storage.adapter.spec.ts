/**
 * @file s3-storage.adapter.spec.ts
 * @description Verifies S3 upload signing, validation, and failure handling without network requests.
 */

import {
    AbortMultipartUploadCommand,
    CompleteMultipartUploadCommand,
    CopyObjectCommand,
    CreateMultipartUploadCommand,
    HeadObjectCommand,
    S3Client,
    type CreateMultipartUploadCommandOutput,
    type HeadObjectCommandOutput,
} from '@aws-sdk/client-s3';
import { ConfigService } from '@nestjs/config';
import { ENV } from 'src/core/config';
import { S3StorageAdapter } from 'src/core/storage/adapter/s3-storage.adapter';
import type {
    StorageCompleteMultipartRequest,
    StorageCopyRequest,
    StorageUploadRequest,
} from 'src/core/storage/port/storage.port';
import { ExceptionKind } from 'src/shared/exception';
import { afterEach, assert, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

describe('S3StorageAdapter', () => {
    /**
     * Asynchronous SDK send signature narrowed to the response fields the adapter reads.
     */
    type SendCommand = (
        command: Parameters<S3Client['send']>[0],
    ) => Promise<Partial<CreateMultipartUploadCommandOutput & HeadObjectCommandOutput>>;

    /**
     * Bucket configured for every operation in this adapter.
     */
    const bucket = 'storage-test';

    let /**
         * Controls SDK operation responses without making network requests.
         */
        send: Mock<SendCommand>,
        /**
         * Signs local requests with the real SDK.
         */
        client: S3Client,
        /**
         * Adapter instance created for each test.
         */
        adapter: S3StorageAdapter;

    beforeEach(() => {
        send = vi.fn<SendCommand>().mockRejectedValue(new Error('Unexpected S3 command'));
        client = new S3Client({
            region: 'us-east-1',
            endpoint: 'http://storage.test:8333',
            forcePathStyle: true,
            credentials: { accessKeyId: 'test', secretAccessKey: 'test' },
            requestChecksumCalculation: 'WHEN_REQUIRED',
            requestHandler: { handle: () => Promise.reject(new Error('Unexpected S3 network request')) },
        });
        adapter = new S3StorageAdapter(
            Object.assign(client, { send }),
            new ConfigService({ [ENV.STORAGE_BUCKET]: bucket }),
        );
    });

    afterEach(() => {
        client?.destroy();
    });

    describe('initiateUpload', () => {
        /**
         * Valid upload request adapted to the single and multipart scenarios.
         */
        let request: StorageUploadRequest;

        beforeEach(() => {
            vi.useFakeTimers({ toFake: ['Date'] });
            vi.setSystemTime(new Date('2026-09-29T10:00:00.250Z'));
            request = {
                key: 'pending/avatar.png',
                contentType: 'image/png',
                sizeBytes: 3,
                cache: { visibility: 'no-store' },
                deadline: new Date('2026-09-29T10:05:00Z'),
            };
        });

        afterEach(() => {
            vi.useRealTimers();
        });

        it('returns a conditional PUT with every client-supplied header signed', async () => {
            const plan = await adapter.initiateUpload(request);

            assert(plan.mode === 'single', 'Expected a single PUT plan');
            const url = new URL(plan.request.url);

            expect(url.host).toBe('storage.test:8333');
            expect(url.pathname).toBe('/storage-test/pending/avatar.png');
            expect(url.searchParams.get('X-Amz-SignedHeaders')).toBe('cache-control;content-type;host;if-none-match');
            expect([...url.searchParams.keys()].filter((key) => /checksum/i.test(key))).toStrictEqual([]);
            expect(plan.request.headers).toStrictEqual({
                'content-type': 'image/png',
                'if-none-match': '*',
                'cache-control': 'no-store',
            });
            expect(send).not.toHaveBeenCalled();
        });

        it.each([
            { deadline: '2026-09-29T10:00:31.750Z', expiresIn: '31', expiresAt: '2026-09-29T10:00:31Z' },
            { deadline: '2026-09-29T10:30:00Z', expiresIn: '300', expiresAt: '2026-09-29T10:05:00Z' },
        ])('signs for $expiresIn whole seconds with deadline $deadline', async ({ deadline, expiresIn, expiresAt }) => {
            const plan = await adapter.initiateUpload({ ...request, deadline: new Date(deadline) });

            assert(plan.mode === 'single', 'Expected a single PUT plan');
            expect(new URL(plan.request.url).searchParams.get('X-Amz-Expires')).toBe(expiresIn);
            expect(plan.request.expiresAt).toStrictEqual(new Date(expiresAt));
        });

        it('uses the original signing timestamp when credential resolution advances the clock', async () => {
            client.config.credentials = () => {
                vi.setSystemTime(new Date('2026-09-29T10:00:05Z'));

                return Promise.resolve({ accessKeyId: 'test', secretAccessKey: 'test' });
            };

            const plan = await adapter.initiateUpload(request);

            assert(plan.mode === 'single', 'Expected a single PUT plan');
            expect(new URL(plan.request.url).searchParams.get('X-Amz-Date')).toBe('20260929T100000Z');
            expect(plan.request.expiresAt).toStrictEqual(request.deadline);
        });

        it.each(['invalid', '2026-09-29T09:59:59Z', '2026-09-29T10:00:00.500Z'])(
            'rejects deadline %s before creating a multipart upload',
            async (deadline) => {
                await expect(
                    adapter.initiateUpload({ ...request, sizeBytes: 8 * 1024 * 1024, deadline: new Date(deadline) }),
                ).rejects.toHaveProperty('kind', ExceptionKind.INVALID_INPUT);
                expect(send).not.toHaveBeenCalled();
            },
        );

        it('attributes single PUT signing failures without creating an upload on S3', async () => {
            const cause = Object.assign(new Error('Credentials unavailable'), { name: 'CredentialsProviderError' });
            client.config.credentials = () => Promise.reject(cause);

            await expect(adapter.initiateUpload(request)).rejects.toMatchObject({
                kind: ExceptionKind.SYSTEM,
                cause,
                context: { stage: 'sign-single-upload' },
            });
            expect(send).not.toHaveBeenCalled();
        });

        describe('multipart uploads', () => {
            beforeEach(() => {
                request = { ...request, sizeBytes: 11 * 1024 * 1024 };
            });

            it('returns signed, ordered URLs for the created session', async () => {
                send.mockResolvedValueOnce({ UploadId: 'session' });

                const plan = await adapter.initiateUpload(request);

                assert(plan.mode === 'multipart', 'Expected a multipart upload plan');
                expect(plan.uploadId).toBe('session');
                expect(plan.partSizeBytes).toBe(5 * 1024 * 1024);
                expect(plan.partCount).toBe(3);
                expect(
                    plan.parts.map(({ partNumber, request: signed }) => {
                        const url = new URL(signed.url);

                        return {
                            partNumber,
                            signedPartNumber: url.searchParams.get('partNumber'),
                            uploadId: url.searchParams.get('uploadId'),
                            signedHeaders: url.searchParams.get('X-Amz-SignedHeaders'),
                            headers: signed.headers,
                            expiresAt: signed.expiresAt,
                        };
                    }),
                ).toStrictEqual(
                    [1, 2, 3].map((partNumber) => ({
                        partNumber,
                        signedPartNumber: String(partNumber),
                        uploadId: 'session',
                        signedHeaders: 'content-length;host',
                        headers: {},
                        expiresAt: request.deadline,
                    })),
                );
                expect(send).toHaveBeenCalledExactlyOnceWith(expect.any(CreateMultipartUploadCommand));
                expect(send.mock.calls[0]?.[0].input).toStrictEqual({
                    Bucket: bucket,
                    Key: request.key,
                    ContentType: request.contentType,
                    CacheControl: 'no-store',
                });
            });

            it('surfaces a failed create without retrying or aborting an unknown session', async () => {
                const cause = Object.assign(new Error('Create response lost'), { code: 'ECONNRESET' });
                send.mockRejectedValueOnce(cause);

                await expect(adapter.initiateUpload(request)).rejects.toMatchObject({
                    kind: ExceptionKind.DEPENDENCY_UNAVAILABLE,
                    cause,
                });
                expect(send).toHaveBeenCalledExactlyOnceWith(expect.any(CreateMultipartUploadCommand));
            });

            it('attributes provider denial to the multipart creation command', async () => {
                const cause = Object.assign(new Error('Access denied'), { $metadata: { httpStatusCode: 403 } });
                send.mockRejectedValueOnce(cause);

                await expect(adapter.initiateUpload(request)).rejects.toMatchObject({
                    kind: ExceptionKind.SYSTEM,
                    cause,
                    context: { stage: 'CreateMultipartUploadCommand' },
                });
                expect(send).toHaveBeenCalledExactlyOnceWith(expect.any(CreateMultipartUploadCommand));
            });

            it('treats a missing upload ID as a system failure', async () => {
                send.mockResolvedValueOnce({});

                await expect(adapter.initiateUpload(request)).rejects.toMatchObject({
                    kind: ExceptionKind.SYSTEM,
                    context: { stage: 'create-multipart-upload' },
                });
                expect(send).toHaveBeenCalledExactlyOnceWith(expect.any(CreateMultipartUploadCommand));
            });

            it.each([
                { cleanup: 'succeeds', abort: () => Promise.resolve({}) },
                { cleanup: 'fails', abort: () => Promise.reject(new Error('Abort unavailable')) },
            ])('preserves the signing failure when multipart cleanup $cleanup', async ({ abort }) => {
                const cause = Object.assign(new Error('Credentials unavailable'), { name: 'CredentialsProviderError' });
                client.config.credentials = () => Promise.reject(cause);

                send.mockResolvedValueOnce({ UploadId: 'session' }).mockImplementationOnce(abort);

                await expect(adapter.initiateUpload(request)).rejects.toMatchObject({
                    kind: ExceptionKind.SYSTEM,
                    cause,
                    context: { stage: 'getSignedUrl' },
                });
                expect(send.mock.calls).toStrictEqual([
                    [expect.any(CreateMultipartUploadCommand)],
                    [expect.any(AbortMultipartUploadCommand)],
                ]);
                expect(send.mock.calls[1]?.[0].input).toStrictEqual({
                    Bucket: bucket,
                    Key: request.key,
                    UploadId: 'session',
                });
            });
        });
    });

    describe('completeMultipart', () => {
        /**
         * Well-formed manifest with opaque ETags observed by the caller.
         */
        const completeRequest: StorageCompleteMultipartRequest = {
            key: 'pending/avatar.png',
            uploadId: 'session',
            partCount: 2,
            parts: [
                { partNumber: 1, etag: '"opaque-1"' },
                { partNumber: 2, etag: '"opaque-2"' },
            ],
        };

        it.each([
            { reason: 'no parts', override: { partCount: 0, parts: [] } },
            { reason: 'fractional count', override: { partCount: 1.5 } },
            { reason: 'count above the limit', override: { partCount: 10_001 } },
            { reason: 'missing part', override: { partCount: 3 } },
            { reason: 'out-of-order parts', override: { parts: [...completeRequest.parts].reverse() } },
            { reason: 'empty ETag', override: { partCount: 1, parts: [{ partNumber: 1, etag: '' }] } },
        ])('rejects a manifest with $reason without sending it', async ({ override }) => {
            await expect(adapter.completeMultipart({ ...completeRequest, ...override })).rejects.toHaveProperty(
                'kind',
                ExceptionKind.INVALID_INPUT,
            );
            expect(send).not.toHaveBeenCalled();
        });

        it('submits the ordered opaque ETags with a destination precondition', async () => {
            send.mockResolvedValueOnce({});

            await expect(adapter.completeMultipart(completeRequest)).resolves.toBeUndefined();

            expect(send).toHaveBeenCalledExactlyOnceWith(expect.any(CompleteMultipartUploadCommand));
            expect(send.mock.calls[0]?.[0].input).toStrictEqual({
                Bucket: bucket,
                Key: completeRequest.key,
                UploadId: completeRequest.uploadId,
                IfNoneMatch: '*',
                MultipartUpload: {
                    Parts: [
                        { PartNumber: 1, ETag: '"opaque-1"' },
                        { PartNumber: 2, ETag: '"opaque-2"' },
                    ],
                },
            });
        });

        it('accepts the largest supported manifest', async () => {
            send.mockResolvedValueOnce({});

            await expect(
                adapter.completeMultipart({
                    ...completeRequest,
                    partCount: 10_000,
                    parts: Array.from({ length: 10_000 }, (_, index) => ({ partNumber: index + 1, etag: '"tag"' })),
                }),
            ).resolves.toBeUndefined();

            expect(send).toHaveBeenCalledExactlyOnceWith(expect.any(CompleteMultipartUploadCommand));
        });

        it.each([
            {
                cause: { name: 'PreconditionFailed', $metadata: { httpStatusCode: 412 } },
                kind: ExceptionKind.RESOURCE_CONFLICT,
            },
            { cause: { name: 'TimeoutError' }, kind: ExceptionKind.DEPENDENCY_UNAVAILABLE },
        ])('surfaces $cause.name without retrying or aborting', async ({ cause, kind }) => {
            send.mockRejectedValueOnce(cause);

            await expect(adapter.completeMultipart(completeRequest)).rejects.toMatchObject({ kind, cause });
            expect(send).toHaveBeenCalledExactlyOnceWith(expect.any(CompleteMultipartUploadCommand));
        });
    });

    describe('headObject', () => {
        it.each([
            {
                head: { ContentLength: 4, ETag: '"opaque-etag"', ContentType: 'image/png', CacheControl: 'no-store' },
                expected: { sizeBytes: 4, etag: '"opaque-etag"', contentType: 'image/png' },
            },
            { head: { ContentLength: 0, ETag: '"empty"' }, expected: { sizeBytes: 0, etag: '"empty"' } },
        ])('returns the storage metadata contract for $head.ContentLength bytes', async ({ head, expected }) => {
            send.mockResolvedValueOnce(head);

            await expect(adapter.headObject('pending/avatar.png')).resolves.toStrictEqual(expected);
        });

        it.each([{ ContentLength: 3 }, { ETag: '"opaque-etag"' }])('rejects incomplete metadata %j', async (head) => {
            send.mockResolvedValueOnce(head);

            await expect(adapter.headObject('pending/avatar.png')).rejects.toMatchObject({
                kind: ExceptionKind.SYSTEM,
                context: { class: S3StorageAdapter.name, method: 'headObject' },
            });
        });

        it('surfaces an unknown SDK error unchanged', async () => {
            const cause = new TypeError('Unexpected SDK failure');
            send.mockRejectedValueOnce(cause);

            await expect(adapter.headObject('pending/avatar.png')).rejects.toBe(cause);
        });

        it('preserves the operation context and cause when S3 denies access', async () => {
            const cause = { name: 'AccessDenied', $metadata: { httpStatusCode: 403 } } as const;
            send.mockRejectedValueOnce(cause);

            await expect(adapter.headObject('pending/avatar.png')).rejects.toMatchObject({
                kind: ExceptionKind.SYSTEM,
                context: { class: S3StorageAdapter.name, method: 'headObject' },
                cause,
            });
        });
    });

    describe('copyObject', () => {
        /**
         * Source and destination of a conditional copy with replacement metadata.
         */
        const copyRequest: StorageCopyRequest = {
            sourceKey: 'pending/avatar #1.png',
            destinationKey: 'avatar/current.webp',
            sourceEtag: '"original-etag"',
            contentType: 'image/webp',
            cache: { visibility: 'public', maxAgeSeconds: 0, sharedMaxAgeSeconds: 120, immutable: true },
        };

        it('copies at the single-copy limit with the caller’s ETag and cache policy', async () => {
            send.mockResolvedValueOnce({ ContentLength: 5_000_000_000, ETag: '"observed-etag"' }).mockResolvedValueOnce(
                {},
            );

            await expect(adapter.copyObject(copyRequest)).resolves.toBeUndefined();

            expect(send.mock.calls).toStrictEqual([[expect.any(HeadObjectCommand)], [expect.any(CopyObjectCommand)]]);
            expect(send.mock.calls[0]?.[0].input).toStrictEqual({ Bucket: bucket, Key: copyRequest.sourceKey });
            expect(send.mock.calls[1]?.[0].input).toStrictEqual({
                Bucket: bucket,
                Key: copyRequest.destinationKey,
                CopySource: 'storage-test/pending/avatar%20%231.png',
                CopySourceIfMatch: copyRequest.sourceEtag,
                IfNoneMatch: '*',
                ContentType: copyRequest.contentType,
                MetadataDirective: 'REPLACE',
                CacheControl: 'public, max-age=0, s-maxage=120, immutable',
            });
        });

        it('rejects an oversized source before copying', async () => {
            send.mockResolvedValueOnce({ ContentLength: 5_000_000_001, ETag: copyRequest.sourceEtag });

            await expect(adapter.copyObject(copyRequest)).rejects.toHaveProperty('kind', ExceptionKind.INVALID_INPUT);
            expect(send).toHaveBeenCalledExactlyOnceWith(expect.any(HeadObjectCommand));
        });

        it('does not copy when the source is missing', async () => {
            const cause = { name: 'NotFound', $metadata: { httpStatusCode: 404 } } as const;
            send.mockRejectedValueOnce(cause);

            await expect(adapter.copyObject(copyRequest)).rejects.toMatchObject({
                kind: ExceptionKind.RESOURCE_NOT_FOUND,
                cause,
            });
            expect(send).toHaveBeenCalledExactlyOnceWith(expect.any(HeadObjectCommand));
        });
    });
});
