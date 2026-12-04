/**
 * @file storage-response-loss.fixture.ts
 * @description Drops accepted storage responses while preserving signed requests and real provider effects.
 */

import type { S3Client } from '@aws-sdk/client-s3';
import { NodeHttpHandler } from '@smithy/node-http-handler';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, request as httpRequest } from 'node:http';
import { Readable } from 'node:stream';
import { finished } from 'node:stream/promises';
import type { StorageSignedRequest } from 'src/core/storage';
import { expect, vi } from 'vitest';

/**
 * Drops the downstream connection only after the provider has accepted the PUT.
 *
 * @param signed Upload instructions whose original signed Host is preserved through the proxy.
 * @param body Uploaded bytes.
 * @throws {Error} If the proxy fails or the simulated response loss does not follow a successful PUT.
 */
export async function putAndDropResponse(signed: StorageSignedRequest, body: Buffer) {
    let upstreamStatus: number | undefined;

    const target = new URL(signed.url),
        timeout = 5_000,
        proxy = createServer((incoming, outgoing) => {
            const upstreamRequest = httpRequest(
                target,
                { method: 'PUT', headers: incoming.headers, timeout },
                (response) => {
                    response.once('end', () => {
                        upstreamStatus = response.statusCode;

                        outgoing.destroy();
                    });

                    response.once('error', () => outgoing.destroy());
                    response.resume();
                },
            );

            upstreamRequest.once('timeout', () => upstreamRequest.destroy(new Error('Upstream upload timed out.')));
            upstreamRequest.once('error', () => outgoing.destroy());

            outgoing.once('close', () => {
                if (upstreamStatus === undefined) {
                    upstreamRequest.destroy();
                }
            });

            incoming.pipe(upstreamRequest);
        });

    await once(proxy.listen(0, '127.0.0.1'), 'listening');

    try {
        const proxyAddress = proxy.address();
        assert(proxyAddress && typeof proxyAddress !== 'string', 'Expected a TCP address for the storage proxy.');

        await expect(
            new Promise<void>((resolve, reject) => {
                const request = httpRequest(
                    {
                        hostname: '127.0.0.1',
                        port: proxyAddress.port,
                        path: `${target.pathname}${target.search}`,
                        method: 'PUT',
                        headers: { ...signed.headers, host: target.host },
                        timeout,
                    },
                    (response) => {
                        response.resume();
                        resolve();
                    },
                );

                request.once('error', reject);
                request.once('timeout', () => request.destroy(new Error('Upload timed out.')));
                request.end(body);
            }),
        ).rejects.toMatchObject({ code: 'ECONNRESET' });

        expect(upstreamStatus).toBe(200);
    } finally {
        await new Promise<void>((resolve, reject) => {
            proxy.close((error) => {
                if (error) {
                    reject(error);

                    return;
                }

                resolve();
            });
            proxy.closeAllConnections();
        });
    }
}

/**
 * Loses SDK responses after the actual provider finishes, including SDK retries.
 *
 * @param client Production client whose transport is temporarily wrapped.
 * @param action Port operation expected to observe a transport failure.
 * @throws {Error} If the client transport is incompatible or storage does not confirm the operation.
 */
export async function runWithDroppedS3Responses(client: S3Client, action: () => Promise<void>) {
    const handler = client.config.requestHandler;

    if (!(handler instanceof NodeHttpHandler)) {
        throw new Error('Expected the Node HTTP transport for the storage client.');
    }

    let firstStatus: number | undefined;

    const originalHandle = handler.handle.bind(handler),
        handleSpy = vi.spyOn(handler, 'handle').mockImplementation(async (...args) => {
            const { response } = await originalHandle(...args),
                body: unknown = response.body;

            if (!(body instanceof Readable)) {
                throw new Error('Expected a readable response from storage.');
            }

            body.resume();
            await finished(body, { cleanup: true });

            firstStatus ??= response.statusCode;

            throw Object.assign(new Error('Storage response lost after provider acceptance.'), { code: 'ECONNRESET' });
        });

    try {
        await action();

        expect(firstStatus).toBe(200);
    } finally {
        handleSpy.mockRestore();
    }
}
