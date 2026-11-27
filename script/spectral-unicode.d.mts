/**
 * @file spectral-unicode.d.mts
 * @description Describes the Spectral rule overrides exposed by the JavaScript ruleset.
 */

import type { oas } from '@stoplight/spectral-rulesets';

/**
 * The built-in validator contract shared by both OpenAPI example rules.
 */
type ExampleValidator = (typeof oas.rules)['oas3-valid-schema-example']['then']['function'];

/**
 * The callable adapter and its configured validator options.
 */
type AdaptedRuleAction = {
    /**
     * The adapter accepts and returns the same values as the built-in validator.
     */
    readonly function: (...args: Parameters<ExampleValidator>) => ReturnType<ExampleValidator>;

    /**
     * The options used by Spectral when it invokes the rule.
     */
    readonly functionOptions: Parameters<ExampleValidator>[1];
};

/**
 * The rule actions exposed for schema and media examples.
 */
declare const ruleset: {
    readonly rules: {
        readonly 'oas3-valid-schema-example': { readonly then: AdaptedRuleAction };
        readonly 'oas3-valid-media-example': { readonly then: AdaptedRuleAction };
    };
};

export default ruleset;
