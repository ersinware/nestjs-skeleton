/**
 * @file trust-proxy.util.ts
 * @description Defines the trusted proxy policy shared by boot validation and HTTP adapter setup.
 */

import { isIP } from 'class-validator';
import { ENV } from 'src/core/config/environment/env.constant';

/**
 * Checks the list syntax before validating each individual proxy address.
 */
const TRUST_PROXY_PATTERN =
    /^(?:false|(?:[\da-fA-F.:]+(?:\/\d{1,3})?|loopback|linklocal|uniquelocal)(?:\s*,\s*(?:[\da-fA-F.:]+(?:\/\d{1,3})?|loopback|linklocal|uniquelocal))*)$/;

/**
 * Validates trusted proxy settings and excludes hop counts, which depend on proxy-chain length.
 *
 * @param value Raw trusted proxy setting.
 * @returns Whether the setting disables trust or lists valid proxies with nonzero CIDR prefixes.
 */
export function isTrustedProxyList(value: unknown): boolean {
    if (typeof value !== 'string' || !TRUST_PROXY_PATTERN.test(value)) {
        return false;
    }

    return (
        value === 'false' ||
        value.split(',').every((entry) => {
            const token = entry.trim();

            if (['loopback', 'linklocal', 'uniquelocal'].includes(token)) {
                return true;
            }

            const [address, prefix] = token.split('/');

            if (address === undefined || !isIP(address)) {
                return false;
            }

            if (prefix === undefined) {
                return true;
            }

            const prefixLength = Number(prefix);

            return prefixLength > 0 && prefixLength <= (isIP(address, 4) ? 32 : 128);
        })
    );
}

/**
 * Reads `TRUST_PROXY` and interprets it for the Fastify adapter.
 *
 * The adapter is constructed before Nest DI. It defaults to trusting no proxy when the trimmed
 * setting is invalid, leaving startup validation to report the configuration error.
 *
 * @returns The value to hand Fastify: `false`, or the comma-separated proxy IP/CIDR list it parses.
 */
export function resolveTrustProxy(): boolean | string {
    const value = process.env[ENV.TRUST_PROXY]?.trim();

    if (value === undefined || value === 'false' || !isTrustedProxyList(value)) {
        return false;
    }

    return value;
}
