/**
 * @file test-module.ts
 * @description Compiles Nest testing modules and provides shared test environment configuration.
 */

import type { DynamicModule, ModuleMetadata, Provider, Type, ValueProvider } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { resolveEnvFilePath, validateConfig, type EnvironmentVariables } from 'src/core/config';

/**
 * Options for compiling an isolated Nest testing module.
 */
type TestModuleOptions = {
    /**
     * Nest modules imported by the test module.
     */
    readonly imports?: Readonly<NonNullable<ModuleMetadata['imports']>>;

    /**
     * Providers declared by the test module.
     */
    readonly providers?: readonly Provider<unknown>[];

    /**
     * Controllers declared by the test module.
     */
    readonly controllers?: readonly Type<unknown>[];

    /**
     * Value replacements for providers registered in the module graph.
     */
    readonly providerOverrides?: readonly Readonly<ValueProvider<unknown>>[];

    /**
     * Replacements for imported modules whose dependency trees the scenario needs to isolate.
     */
    readonly moduleOverrides?: readonly {
        /**
         * Imported module to replace.
         */
        readonly module: Type<unknown> | DynamicModule;

        /**
         * Module that supplies the dependencies required by the scenario.
         */
        readonly useModule: Type<unknown> | DynamicModule;
    }[];

    /**
     * Whether to call `module.init()` after compilation.
     */
    readonly init?: boolean;
};

/**
 * Loads the selected test environment for a module that needs application configuration.
 *
 * @param options.values Scenario-specific values read through ConfigService.
 * @returns Global configuration module to include in the testing module's imports.
 */
export function createTestConfigModule({
    values,
}: {
    readonly values?: Readonly<Partial<EnvironmentVariables>>;
} = {}): Promise<DynamicModule> {
    return ConfigModule.forRoot({
        isGlobal: true,
        envFilePath: resolveEnvFilePath(),
        validate: validateConfig,
        ...(values === undefined ? {} : { load: [() => values] }),
    });
}

/**
 * Compiles a testing module and runs its lifecycle hooks by default.
 *
 * @param options.imports Modules to import.
 * @param options.providers Providers declared in the test module.
 * @param options.controllers Controllers declared in the test module.
 * @param options.providerOverrides Provider replacements to apply before compilation.
 * @param options.moduleOverrides Module replacements to apply before compilation.
 * @param options.init Whether to initialize lifecycle hooks immediately.
 * @returns Compiled testing module.
 * @throws {Error} If compilation or initialization fails. Closes the compiled module on initialization failure.
 */
export async function createTestModule({
    imports = [],
    providers = [],
    controllers = [],
    providerOverrides = [],
    moduleOverrides = [],
    init = true,
}: TestModuleOptions = {}): Promise<TestingModule> {
    const builder = Test.createTestingModule({
        imports: [...imports],
        providers: [...providers],
        controllers: [...controllers],
    });

    for (const { module, useModule } of moduleOverrides) {
        builder.overrideModule(module).useModule(useModule);
    }

    for (const { provide, useValue } of providerOverrides) {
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
