/**
 * @file command.pipeline.spec.ts
 * @description Verifies ordered command dispatch and failure propagation.
 */

import { Command, type CommandBus, type ICommand } from '@nestjs/cqrs';
import { CommandPipeline, type ICommandBehavior } from 'src/core/cqrs/command.pipeline';
import { beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

describe('CommandPipeline', () => {
    let /**
         * Ordered behaviors configured for the dispatch.
         */
        behaviors: ICommandBehavior[],
        /**
         * Captures commands that reach the framework bus.
         */
        dispatch: MockInstance<CommandBus['execute']>,
        /**
         * Fresh chain for the command being dispatched.
         */
        pipeline: CommandPipeline;

    beforeEach(() => {
        const bus: Pick<CommandBus, 'execute'> = {
            execute: () => {
                throw new Error('Unexpected command dispatch.');
            },
        };
        behaviors = [];
        dispatch = vi.spyOn(bus, 'execute');

        // The pipeline uses only the dispatch method of the framework bus.
        pipeline = new CommandPipeline(bus as CommandBus, behaviors);
    });

    it('dispatches directly and preserves the handler result when the chain is empty', async () => {
        const command = new Command<string>();
        dispatch.mockResolvedValue('updated profile');

        await expect(pipeline.execute(command)).resolves.toBe('updated profile');

        expect(dispatch).toHaveBeenCalledExactlyOnceWith(command);
    });

    it('wraps the handler with behaviors in registration order', async () => {
        const command = new Command<string>(),
            steps: string[] = [];

        behaviors.push(
            {
                async execute<T>(_: ICommand, next: () => Promise<T>): Promise<T> {
                    steps.push('first before');

                    const result = await next();

                    steps.push('first after');

                    return result;
                },
            },
            {
                async execute<T>(_: ICommand, next: () => Promise<T>): Promise<T> {
                    steps.push('second before');

                    const result = await next();

                    steps.push('second after');

                    return result;
                },
            },
        );
        dispatch.mockImplementation(() => {
            steps.push('handler');

            return Promise.resolve('updated profile');
        });

        await expect(pipeline.execute(command)).resolves.toBe('updated profile');

        expect(steps).toStrictEqual(['first before', 'second before', 'handler', 'second after', 'first after']);
        expect(dispatch).toHaveBeenCalledExactlyOnceWith(command);
    });

    it('preserves a behavior rejection and skips dispatch when the behavior stops the chain', async () => {
        const error = new Error('Command was blocked.');
        behaviors.push({ execute: () => Promise.reject(error) });

        await expect(pipeline.execute(new Command<string>())).rejects.toBe(error);

        expect(dispatch).not.toHaveBeenCalled();
    });

    it('preserves a handler rejection through the chain', async () => {
        const error = new Error('Command handler failed.');
        behaviors.push({ execute: (_, next) => next() });
        dispatch.mockRejectedValue(error);

        await expect(pipeline.execute(new Command<string>())).rejects.toBe(error);
    });
});
