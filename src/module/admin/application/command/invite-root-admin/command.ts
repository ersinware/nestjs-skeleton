/**
 * @file command.ts
 * @description Defines the startup-only initial root invitation command.
 */

import { Command } from '@nestjs/cqrs';

/**
 * Requests an initial root invitation for the configured address.
 */
export class InviteRootAdminCommand extends Command<void> {}
