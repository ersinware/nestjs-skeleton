/**
 * @file trust-proxy.util.spec.ts
 * @description Verifies the proxy trust setting passed to Fastify before boot validation.
 */

import { ENV } from 'src/core/config/environment/env.constant';
import { resolveTrustProxy } from 'src/core/config/environment/trust-proxy.util';
import { afterEach, describe, expect, it, vi } from 'vitest';

describe('resolveTrustProxy', () => {
    afterEach(() => {
        vi.unstubAllEnvs();
    });

    it.each([undefined, '', ' \t ', 'false', ' false '])('disables proxy trust for %j', (value) => {
        vi.stubEnv(ENV.TRUST_PROXY, value);

        expect(resolveTrustProxy()).toBe(false);
    });

    it.each(['true', ' true ', '2', 'proxy.example', ',loopback', 'loopback,', 'loopback,,linklocal'])(
        'disables proxy trust for unsupported configuration %j',
        (value) => {
            vi.stubEnv(ENV.TRUST_PROXY, value);

            expect(resolveTrustProxy()).toBe(false);
        },
    );

    it.each(['0.0.0.0/0', '::/0', 'loopback, 192.0.2.0/00', '192.0.2.1/33', 'loopback, 192.0.2.256'])(
        'disables proxy trust when an address or CIDR prefix is invalid in %j',
        (value) => {
            vi.stubEnv(ENV.TRUST_PROXY, value);

            expect(resolveTrustProxy()).toBe(false);
        },
    );

    it.each(['192.0.2.1', '192.0.2.0/24, 2001:db8::/32', 'loopback,linklocal,uniquelocal'])(
        'passes the configured proxy list %j to the adapter',
        (value) => {
            vi.stubEnv(ENV.TRUST_PROXY, value);

            expect(resolveTrustProxy()).toBe(value);
        },
    );

    it('trims whitespace surrounding the configured list', () => {
        vi.stubEnv(ENV.TRUST_PROXY, ' \tloopback, 192.0.2.1 ');

        expect(resolveTrustProxy()).toBe('loopback, 192.0.2.1');
    });
});
