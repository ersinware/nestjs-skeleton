/**
 * @file session-token.fixture.ts
 * @description Opens production-backed sessions and issues bearer tokens for HTTP test fixtures.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
    ACCESS_TOKEN_TYPE,
    AccessTokenLifetimePolicy,
    TOKEN_AUTH_ACCESS_TOKEN_PORT,
    type AccessTokenPayload,
} from 'src/core/security/auth';
import { OpenSessionOutcome, TOKEN_SESSION_PORT, type ISessionPort } from 'src/core/security/session';
import type { ITokenPort } from 'src/core/security/token';
import { PrincipalType, type Permission } from 'src/shared/domain/principal';
import type { TestApp } from 'test/shared/test-app';

/**
 * Opened fixture session and its signed bearer token.
 */
export type OpenedSession = {
    /**
     * Fixture principal ID.
     */
    readonly id: string;

    /**
     * Principal type used for the session and token.
     */
    readonly principalType: PrincipalType;

    /**
     * Session identifier in Redis.
     */
    readonly sid: string;

    /**
     * Signed bearer token for the session.
     */
    readonly token: string;
};

/**
 * Opens a real admin session and issues its access token for HTTP tests.
 *
 * @param app Running application with the production session and token providers.
 * @param id Fixture admin ID.
 * @param permissions Permissions encoded in the access token.
 * @returns Signed bearer token for the session.
 */
export async function openAdminSession(app: TestApp, id: string, permissions: readonly Permission[]): Promise<string> {
    return (await openSession(app, id, PrincipalType.ADMIN, permissions)).token;
}

/**
 * Opens a real user session and issues its access token for HTTP tests.
 *
 * @param app Running application with the production session and token providers.
 * @param id Fixture user ID.
 * @param permissions Permissions encoded in the access token.
 * @returns Signed bearer token for the session.
 */
export async function openUserSession(app: TestApp, id: string, permissions: readonly Permission[]): Promise<string> {
    return (await openSession(app, id, PrincipalType.USER, permissions)).token;
}

/**
 * Registers a fixture principal's session before issuing its access token.
 *
 * @param app Running application with the production session and token providers.
 * @param principalId Fixture principal ID.
 * @param principalType Principal type used for the session and token.
 * @param permissions Permissions encoded in the access token.
 * @returns Session identifiers and signed bearer token.
 */
export async function openSession(
    app: TestApp,
    principalId: string,
    principalType: PrincipalType,
    permissions: readonly Permission[],
): Promise<OpenedSession> {
    const { outcome, session } = await app
        .get<ISessionPort>(TOKEN_SESSION_PORT)
        .openSession({ key: randomUUID(), fingerprint: 'http-session-fixture' }, principalId, principalType, 0);

    assert(outcome === OpenSessionOutcome.OPENED, `Could not open the fixture session: ${outcome}.`);

    const token = await app
        .get<ITokenPort<typeof ACCESS_TOKEN_TYPE>>(TOKEN_AUTH_ACCESS_TOKEN_PORT)
        .sign<AccessTokenPayload>(ACCESS_TOKEN_TYPE, {
            sub: principalId,
            principalType,
            sid: session.sid,
            sessionVersion: session.sessionVersion,
            permissions,
            exp: app.get(AccessTokenLifetimePolicy).getAccessExpiresAt(session.refreshExpiresAt),
        });

    return {
        id: principalId,
        principalType,
        sid: session.sid,
        token,
    };
}
