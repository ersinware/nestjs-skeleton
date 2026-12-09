/**
 * @file index.ts
 * @description Public entry point of the config concern. Nothing outside may import past this barrel.
 */

export { parseTtlToSeconds } from 'src/core/config/duration.util';
export { resolveDatabaseUrl } from 'src/core/config/environment/database-url';
export { resolveEnvFilePath } from 'src/core/config/environment/env-file.util';
export { ENV } from 'src/core/config/environment/env.constant';
export { validateConfig } from 'src/core/config/environment/env.validation';
export type { EnvironmentVariables } from 'src/core/config/environment/env.validation';
export { Environment } from 'src/core/config/environment/node-env.enum';
export { RUNTIME_FLAG } from 'src/core/config/environment/runtime-flag.constant';
export { resolveTrustProxy } from 'src/core/config/environment/trust-proxy.util';
export {
    GLOBAL_PREFIX,
    PATH_HEALTH_READY,
    PATH_HEALTH_STATUS,
    ROUTE_DOCS,
    ROUTE_HEALTH,
    ROUTE_HEALTH_LIVE,
    ROUTE_HEALTH_READY,
    ROUTE_HEALTH_STATUS,
} from 'src/core/config/path.constant';
export { ACTIVE_VERSIONS, DEFAULT_API_VERSION, VERSION_1, VERSION_PREFIX } from 'src/core/config/version.constant';
export type { APIVersion } from 'src/core/config/version.constant';
