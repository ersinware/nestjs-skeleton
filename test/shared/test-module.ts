/**
 * @file test-module.ts
 * @description Creates and initializes isolated Nest testing modules with validated test configuration.
 */

import type { ModuleMetadata } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { resolveEnvFilePath, validateConfig } from 'src/core/config';

/**
 * Options for compiling an isolated E2E testing module.
 */
type TestModuleOptions = {
    /**
     * Nest modules to import alongside the global test configuration module.
     */
    readonly imports?: ModuleMetadata['imports'];

    /**
     * Provider replacements for external test doubles or targeted fault injection.
     */
    readonly overrides?: readonly {
        /**
         * Injection token for the provider to replace.
         */
        readonly provide: string | symbol;

        /**
         * Replacement value for the provider.
         */
        readonly useValue: unknown;
    }[];

    /**
     * Whether to call `module.init()` after compilation.
     */
    readonly init?: boolean;
};

/**
 * Compiles (and optionally initializes) a testing module with the shared global test configuration.
 *
 * @param options.imports Modules to import alongside `ConfigModule`.
 * @param options.overrides Provider overrides to apply before compilation.
 * @param options.init Whether to initialize lifecycle hooks immediately.
 * @returns Compiled (and initialized when `init` is true) testing module.
 * @throws {Error} If compilation or initialization fails; closes the module before rethrowing.
 */
export async function createTestModule({
    imports = [],
    overrides = [],
    init = true,
}: TestModuleOptions = {}): Promise<TestingModule> {
    const builder = Test.createTestingModule({
        imports: [
            ConfigModule.forRoot({ isGlobal: true, envFilePath: resolveEnvFilePath(), validate: validateConfig }),
            ...imports,
        ],
    });

    for (const { provide, useValue } of overrides) {
        builder.overrideProvider(provide).useValue(useValue);
    }

    const module = await builder.compile();

    if (!init) {
        return module;
    }

    try {
        return await module.init();
    } catch (error) {
        await module.close();

        throw error;
    }
}
