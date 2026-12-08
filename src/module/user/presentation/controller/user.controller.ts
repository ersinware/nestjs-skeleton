/**
 * @file user.controller.ts
 * @description HTTP endpoints of the user bounded context: public registration, self-service profile management, and the permission-gated admin operations (lookup, ban/unban, permissions).
 */

import {
    Body,
    Controller,
    Delete,
    Get,
    HttpCode,
    HttpStatus,
    Param,
    Patch,
    Post,
    Put,
    Query,
    Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiNoContentResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { plainToInstance } from 'class-transformer';
import type { FastifyRequest } from 'fastify';
import { VERSION_1 } from 'src/core/config';
import { CommandPipeline, QueryPipeline } from 'src/core/cqrs';
import {
    ApiDefaultAccessDeniedResponse,
    ApiDefaultDependencyUnavailableResponse,
    ApiDefaultInternalServerErrorResponse,
    ApiDefaultInvalidRequestResponse,
    ApiDefaultOkResponsePaginated,
    ApiDefaultRateLimitedResponse,
    ApiDefaultResourceConflictResponse,
    ApiDefaultResourceNotFoundResponse,
    ApiDefaultUnauthenticatedResponse,
    ApiIdempotencyKey,
} from 'src/core/doc';
import {
    HttpCache,
    HttpCachePolicy,
    IdempotencyKey,
    ParamIdDto,
    QuerySearchDto,
    RequestValidationMessage,
    ResponsePaginationDto,
    ResponsePermissionCatalogDto,
    ResponseSingleUploadInitiateDto,
    ROUTE_PARAM_ID,
} from 'src/core/http';
import { Audited } from 'src/core/observability/audit';
import { CurrentPrincipal, Permissions, PrincipalOnly, Public } from 'src/core/security/auth';
import { RateLimit, RateLimitPolicy } from 'src/core/security/rate-limiting';
import { ActivateUserCommand } from 'src/module/user/application/command/activate-user/command';
import { BanUserCommand } from 'src/module/user/application/command/ban-user/command';
import { ChangeUserPasswordCommand } from 'src/module/user/application/command/change-user-password/command';
import { ConfirmUserEmailChangeCommand } from 'src/module/user/application/command/confirm-user-email-change/command';
import { DeleteUserCommand } from 'src/module/user/application/command/delete-user/command';
import { InitiateUserAvatarChangeCommand } from 'src/module/user/application/command/initiate-user-avatar-change/command';
import { InitiateUserEmailChangeCommand } from 'src/module/user/application/command/initiate-user-email-change/command';
import { InitiateUserRegistrationCommand } from 'src/module/user/application/command/initiate-user-registration/command';
import { RegisterUserCommand } from 'src/module/user/application/command/register-user/command';
import { ReplaceUserPermissionsCommand } from 'src/module/user/application/command/replace-user-permissions/command';
import { ResendUserActivationCommand } from 'src/module/user/application/command/resend-user-activation/command';
import { UnbanUserCommand } from 'src/module/user/application/command/unban-user/command';
import { UpdateUserCommand } from 'src/module/user/application/command/update-user/command';
import { GetFreshUserByIdQuery } from 'src/module/user/application/query/get-fresh-user-by-id/query';
import { GetUserByIdQuery } from 'src/module/user/application/query/get-user-by-id/query';
import { ListUserPermissionCatalogQuery } from 'src/module/user/application/query/list-user-permission-catalog/query';
import { ListUsersQuery } from 'src/module/user/application/query/list-users/query';
import { PatchUserPasswordDto } from 'src/module/user/presentation/dto/patch-user-password.dto';
import { PatchUserDto } from 'src/module/user/presentation/dto/patch-user.dto';
import { PostUserActivationResendDto } from 'src/module/user/presentation/dto/post-user-activation-resend.dto';
import { PostUserActivationDto } from 'src/module/user/presentation/dto/post-user-activation.dto';
import { PostUserAvatarChangeInitiateDto } from 'src/module/user/presentation/dto/post-user-avatar-change-initiate.dto';
import { PostUserEmailChangeConfirmDto } from 'src/module/user/presentation/dto/post-user-email-change-confirm.dto';
import { PostUserEmailChangeInitiateDto } from 'src/module/user/presentation/dto/post-user-email-change-initiate.dto';
import { PostUserRegistrationInitiateDto } from 'src/module/user/presentation/dto/post-user-registration-initiate.dto';
import { PostUserRegistrationDto } from 'src/module/user/presentation/dto/post-user-registration.dto';
import { PutUserPermissionsDto } from 'src/module/user/presentation/dto/put-user-permissions.dto';
import { ResponseUserDto } from 'src/module/user/presentation/dto/response-user.dto';
import { Permission, PrincipalAuditAction, PrincipalType, type Principal } from 'src/shared/domain/principal';
import { InvalidInputMessage, ResourceConflictMessage } from 'src/shared/exception';

/**
 * User endpoints: public registration, self-scoped profile routes (`me`) pinned to user principals,
 * and the permission-gated operations an administrator performs on users. Responses are serialized
 * through the whitelist DTOs so internal fields never leak.
 */
@Controller({
    path: 'user',
    version: VERSION_1,
})
@ApiTags('user')
@ApiDefaultRateLimitedResponse()
@ApiDefaultInternalServerErrorResponse()
@ApiDefaultDependencyUnavailableResponse()
export class UserController {
    /**
     * Initializes the controller with the command and query pipelines.
     *
     * @param commandPipeline The CQRS command pipeline (invalidation behavior applies)
     * @param queryPipeline The CQRS query pipeline (caching behavior applies)
     */
    constructor(
        private readonly commandPipeline: CommandPipeline,
        private readonly queryPipeline: QueryPipeline,
    ) {}

    /**
     * Soft-deletes the currently authenticated user's account.
     *
     * @param request HTTP request providing the method and matched route template
     * @param idempotencyKey Validated UUID v4 identifying this logical deletion
     * @param principal The verified principal of the current request
     * @throws {ResourceNotFoundException} When the user does not exist
     * @throws {DependencyUnavailableException} When a required database operation, including audit persistence, is unavailable
     * @throws {ResourceConflictException} When the key belongs to a different request or persistence rejects a concurrent modification
     * @throws {InvalidInputException} When the idempotency key is missing or invalid
     * @throws {SystemException} When the delivery queue does not accept every required job
     */
    @Delete('me')
    @HttpCode(HttpStatus.NO_CONTENT)
    @PrincipalOnly(PrincipalType.USER)
    @RateLimit(RateLimitPolicy.DEFAULT)
    @ApiBearerAuth()
    @ApiOperation({
        summary: 'Delete current user account',
        description: 'Deletes the current user account and revokes its sessions asynchronously.',
    })
    @ApiIdempotencyKey()
    @ApiNoContentResponse({ description: 'User account successfully deleted.' })
    @ApiDefaultInvalidRequestResponse(InvalidInputMessage.IDEMPOTENCY_KEY)
    @ApiDefaultUnauthenticatedResponse()
    @ApiDefaultAccessDeniedResponse()
    @ApiDefaultResourceNotFoundResponse()
    @ApiDefaultResourceConflictResponse()
    async deleteMe(
        @Req() request: FastifyRequest,
        @IdempotencyKey() idempotencyKey: string,
        @CurrentPrincipal() principal: Principal,
    ) {
        await this.commandPipeline.execute(
            new DeleteUserCommand(
                {
                    key: idempotencyKey,
                    canonicalValue: JSON.stringify([request.method, request.routeOptions.url!, principal.id]),
                },
                principal.id,
            ),
        );
    }

    /**
     * Retrieves the currently authenticated user's profile; the target id comes from the verified
     * token, never from the client.
     *
     * @param principal The verified principal of the current request
     * @returns The serialized profile of the current user
     * @throws {ResourceNotFoundException} When no non-deleted user exists with the given ID
     * @throws {DependencyUnavailableException} When the account database is unavailable
     */
    @Get('me')
    @HttpCode(HttpStatus.OK)
    @PrincipalOnly(PrincipalType.USER)
    @RateLimit(RateLimitPolicy.DEFAULT)
    @HttpCache(HttpCachePolicy.PRIVATE_REVALIDATE)
    @ApiBearerAuth()
    @ApiOperation({
        summary: 'Get current user profile',
        description: 'Retrieves profile details of the currently authenticated user.',
    })
    @ApiOkResponse({ description: 'User details successfully retrieved.', type: ResponseUserDto })
    @ApiDefaultUnauthenticatedResponse()
    @ApiDefaultAccessDeniedResponse()
    @ApiDefaultResourceNotFoundResponse()
    async getMe(@CurrentPrincipal() principal: Principal): Promise<ResponseUserDto> {
        return plainToInstance(ResponseUserDto, await this.queryPipeline.execute(new GetUserByIdQuery(principal.id)));
    }

    /**
     * Retrieves a specific user's profile by unique identifier.
     *
     * @param params The path parameters carrying the target user ID
     * @returns The serialized profile of the requested user
     * @throws {ResourceNotFoundException} When no non-deleted user exists with the given ID
     * @throws {DependencyUnavailableException} When the account database is unavailable
     */
    @Get(ROUTE_PARAM_ID)
    @HttpCode(HttpStatus.OK)
    @Permissions(Permission.USER_ACCOUNT_READ)
    @RateLimit(RateLimitPolicy.DEFAULT)
    @HttpCache(HttpCachePolicy.PRIVATE_REVALIDATE)
    @Audited(PrincipalAuditAction.PERSONAL_DATA_ACCESSED)
    @ApiBearerAuth()
    @ApiOperation({
        summary: 'Get user by ID',
        description: `Retrieves a specific user account. Requires the '${Permission.USER_ACCOUNT_READ}' permission.`,
    })
    @ApiOkResponse({ description: 'User details successfully retrieved.', type: ResponseUserDto })
    @ApiDefaultInvalidRequestResponse(RequestValidationMessage.PARAM)
    @ApiDefaultUnauthenticatedResponse()
    @ApiDefaultAccessDeniedResponse()
    @ApiDefaultResourceNotFoundResponse()
    async getById(@Param() params: ParamIdDto): Promise<ResponseUserDto> {
        return plainToInstance(ResponseUserDto, await this.queryPipeline.execute(new GetUserByIdQuery(params.id)));
    }

    /**
     * Lists user accounts with pagination and optional search.
     *
     * @param query The pagination and search query parameters
     * @returns The paginated list of user profiles
     * @throws {DependencyUnavailableException} When the account database is unavailable
     */
    @Get()
    @HttpCode(HttpStatus.OK)
    @Permissions(Permission.USER_ACCOUNT_READ)
    @RateLimit(RateLimitPolicy.DEFAULT)
    @HttpCache(HttpCachePolicy.PRIVATE_REVALIDATE)
    @Audited(PrincipalAuditAction.PERSONAL_DATA_ACCESSED)
    @ApiBearerAuth()
    @ApiOperation({
        summary: 'List users',
        description: `Retrieves user accounts with pagination and optional search. Requires the '${Permission.USER_ACCOUNT_READ}' permission.`,
    })
    @ApiDefaultOkResponsePaginated({ message: 'Users successfully retrieved.', model: ResponseUserDto })
    @ApiDefaultInvalidRequestResponse(RequestValidationMessage.PARAM)
    @ApiDefaultUnauthenticatedResponse()
    @ApiDefaultAccessDeniedResponse()
    async list(@Query() query: QuerySearchDto): Promise<ResponsePaginationDto<ResponseUserDto>> {
        const { data, total } = await this.queryPipeline.execute(new ListUsersQuery(query));

        return new ResponsePaginationDto<ResponseUserDto>(
            // Copied because plainToInstance maps arrays only through its mutable-array overload.
            plainToInstance(ResponseUserDto, [...data]),
            total,
            query.page,
            query.limit,
        );
    }

    /**
     * Lists the permissions a user may be granted, for the permission-management screen.
     * Declared ahead of the `:id` route so the static segment is matched first.
     *
     * @returns The grantable user catalog
     */
    @Get('permission')
    @HttpCode(HttpStatus.OK)
    @Permissions(Permission.USER_PERMISSION_MANAGE)
    @RateLimit(RateLimitPolicy.DEFAULT)
    @HttpCache(HttpCachePolicy.PRIVATE_REVALIDATE)
    @ApiBearerAuth()
    @ApiOperation({
        summary: 'List grantable user permissions',
        description: `Lists every permission a user may be granted. Requires the '${Permission.USER_PERMISSION_MANAGE}' permission.`,
    })
    @ApiOkResponse({ description: 'Catalog successfully retrieved.', type: ResponsePermissionCatalogDto })
    @ApiDefaultUnauthenticatedResponse()
    @ApiDefaultAccessDeniedResponse()
    async listPermissionCatalog(): Promise<ResponsePermissionCatalogDto> {
        return plainToInstance(
            ResponsePermissionCatalogDto,
            await this.queryPipeline.execute(new ListUserPermissionCatalogQuery()),
        );
    }

    /**
     * Updates the currently authenticated user's name and/or avatar; the target id comes from the verified
     * token, never from the client.
     *
     * @param principal The verified principal of the current request
     * @param patchUserDto Optional display name and/or uploaded avatar with its proof
     * @returns The updated, serialized profile of the current user
     * @throws {ResourceNotFoundException} When no non-deleted user exists with the given ID
     * @throws {DependencyUnavailableException} When storage or a required database operation, including audit persistence, is unavailable
     * @throws {ResourceConflictException} When the upload proof is replayed or persistence rejects a concurrent modification
     * @throws {SystemException} When the loaded account is deleted or pending activation, verified upload keys violate invariants, storage configuration or metadata is invalid, or required jobs are not accepted
     * @throws {AccessDeniedException} When the upload proof belongs to another account or the account is banned
     * @throws {InvalidInputException} When the upload proof is invalid or expired, or the profile binding or uploaded metadata does not match
     */
    @Patch('me')
    @HttpCode(HttpStatus.OK)
    @PrincipalOnly(PrincipalType.USER)
    @RateLimit(RateLimitPolicy.DEFAULT)
    @ApiBearerAuth()
    @ApiOperation({
        summary: 'Update current user profile',
        description:
            "Updates the current user's name, avatar, or both. Avatar updates require the same optional name and descriptor used at initiation. Empty bodies are rejected.",
    })
    @ApiOkResponse({ description: 'User successfully updated.', type: ResponseUserDto })
    @ApiDefaultInvalidRequestResponse()
    @ApiDefaultUnauthenticatedResponse()
    @ApiDefaultAccessDeniedResponse()
    @ApiDefaultResourceNotFoundResponse()
    @ApiDefaultResourceConflictResponse()
    async updateMe(
        @CurrentPrincipal() principal: Principal,
        @Body() patchUserDto: PatchUserDto,
    ): Promise<ResponseUserDto> {
        await this.commandPipeline.execute(
            new UpdateUserCommand(principal.id, patchUserDto.name, patchUserDto.avatar, patchUserDto.uploadToken),
        );

        return plainToInstance(
            ResponseUserDto,
            await this.queryPipeline.execute(new GetFreshUserByIdQuery(principal.id)),
        );
    }

    /**
     * Changes the currently authenticated user's password; the current password must be verified so
     * a hijacked session cannot take the account over.
     *
     * @param request HTTP method and matched route template.
     * @param idempotencyKey Validated logical request UUID v4.
     * @param principal The verified principal of the current request
     * @param patchUserPasswordDto The payload carrying the current and new passwords
     * @throws {InvalidInputException} When the idempotency key or payload is invalid, the current password is wrong, or the new password is unchanged
     * @throws {ResourceNotFoundException} When the user does not exist
     * @throws {AccessDeniedException} When the loaded account is banned
     * @throws {DependencyUnavailableException} When a required database operation, including audit persistence, is unavailable
     * @throws {ResourceConflictException} When the key belongs to a different request, or the operation conflicts with current state.
     * @throws {SystemException} When the loaded account violates the mutation contract or required jobs are not accepted
     */
    @Patch('me/password')
    @HttpCode(HttpStatus.NO_CONTENT)
    @PrincipalOnly(PrincipalType.USER)
    @RateLimit(RateLimitPolicy.CREDENTIAL_CHANGE)
    @ApiBearerAuth()
    @ApiOperation({
        summary: 'Change current user password',
        description: 'Changes the password and revokes sessions asynchronously. Sign in again with the new password.',
    })
    @ApiIdempotencyKey()
    @ApiNoContentResponse({
        description: 'Password successfully changed.',
    })
    // Generic 400 on purpose: payload validation, a wrong current password, and password reuse all
    // share the status, so naming one cause would document the endpoint as if the others did not exist.
    @ApiDefaultInvalidRequestResponse()
    @ApiDefaultUnauthenticatedResponse()
    @ApiDefaultAccessDeniedResponse()
    @ApiDefaultResourceNotFoundResponse()
    @ApiDefaultResourceConflictResponse()
    async changePasswordMe(
        @Req() request: FastifyRequest,
        @IdempotencyKey() idempotencyKey: string,
        @CurrentPrincipal() principal: Principal,
        @Body() patchUserPasswordDto: PatchUserPasswordDto,
    ) {
        await this.commandPipeline.execute(
            new ChangeUserPasswordCommand(
                {
                    key: idempotencyKey,
                    canonicalValue: JSON.stringify([
                        request.method,
                        request.routeOptions.url!,
                        principal.id,
                        patchUserPasswordDto.currentPassword,
                        patchUserPasswordDto.newPassword,
                    ]),
                },
                principal.id,
                patchUserPasswordDto.currentPassword,
                patchUserPasswordDto.newPassword,
            ),
        );
    }

    /**
     * Prepares a profile avatar upload without changing the authenticated account.
     *
     * @param principal Verified user selecting their own avatar
     * @param body Avatar descriptor and optional normalized name bound to the final PATCH
     * @returns Signed PUT and profile upload proof
     * @throws {ResourceNotFoundException} When the account is missing or deleted
     * @throws {AccessDeniedException} When the account is banned
     * @throws {DependencyUnavailableException} When database, storage, or audit persistence is unavailable
     * @throws {SystemException} When the account is pending activation, storage configuration or authorization fails, or the storage plan violates the contract
     */
    @Post('me/avatar/initiate')
    @HttpCode(HttpStatus.OK)
    @PrincipalOnly(PrincipalType.USER)
    @RateLimit(RateLimitPolicy.AVATAR_UPLOAD_INITIATE)
    @ApiBearerAuth()
    @ApiOperation({
        summary: 'Prepare current user avatar change',
        description:
            'Returns an avatar upload request and token. Upload within five minutes, then PATCH within ten minutes using the token and the same avatar details and optional name.',
    })
    @ApiOkResponse({ type: ResponseSingleUploadInitiateDto, description: 'Avatar upload request and token.' })
    @ApiDefaultInvalidRequestResponse(RequestValidationMessage.PAYLOAD)
    @ApiDefaultUnauthenticatedResponse()
    @ApiDefaultAccessDeniedResponse()
    @ApiDefaultResourceNotFoundResponse()
    async initiateAvatarChange(
        @CurrentPrincipal() principal: Principal,
        @Body() body: PostUserAvatarChangeInitiateDto,
    ): Promise<ResponseSingleUploadInitiateDto> {
        return plainToInstance(
            ResponseSingleUploadInitiateDto,
            await this.commandPipeline.execute(
                new InitiateUserAvatarChangeCommand(principal.id, body.avatar, body.name),
            ),
        );
    }

    /**
     * Initiates email verification without changing the current address or sessions.
     *
     * @param request HTTP request providing the method and matched route template
     * @param idempotencyKey Validated UUID v4 identifying this logical request
     * @param principal The verified principal requesting the change
     * @param postUserEmailChangeInitiateDto The new address and current password proof
     * @throws {ResourceNotFoundException} When the account no longer exists
     * @throws {SystemException} When a deleted or pending account reaches this authenticated flow, or the queue does not accept every required job
     * @throws {InvalidInputException} When the idempotency key is absent or invalid, or the password is wrong or the address is unchanged
     * @throws {ResourceConflictException} When the key belongs to a different request or the address is in use or the loaded account changed
     * @throws {AccessDeniedException} When the account is banned
     * @throws {DependencyUnavailableException} When a required database operation, including audit persistence, is unavailable
     */
    @Post('me/email/initiate')
    @HttpCode(HttpStatus.NO_CONTENT)
    @PrincipalOnly(PrincipalType.USER)
    @RateLimit(RateLimitPolicy.CREDENTIAL_CHANGE)
    @ApiBearerAuth()
    @ApiOperation({
        summary: 'Initiate current user email change',
        description:
            'Verifies the current password and emails a confirmation link to the new address, replacing any prior link. Current email and sessions stay unchanged.',
    })
    @ApiIdempotencyKey()
    @ApiNoContentResponse({
        description: 'Confirmation email requested; delivery is asynchronous.',
    })
    @ApiDefaultInvalidRequestResponse()
    @ApiDefaultUnauthenticatedResponse()
    @ApiDefaultAccessDeniedResponse()
    @ApiDefaultResourceNotFoundResponse()
    @ApiDefaultResourceConflictResponse()
    async initiateEmailChangeMe(
        @Req() request: FastifyRequest,
        @IdempotencyKey() idempotencyKey: string,
        @CurrentPrincipal() principal: Principal,
        @Body() postUserEmailChangeInitiateDto: PostUserEmailChangeInitiateDto,
    ) {
        await this.commandPipeline.execute(
            new InitiateUserEmailChangeCommand(
                {
                    key: idempotencyKey,
                    canonicalValue: JSON.stringify([
                        request.method,
                        request.routeOptions.url!,
                        principal.id,
                        postUserEmailChangeInitiateDto.newEmail,
                        postUserEmailChangeInitiateDto.currentPassword,
                    ]),
                },
                principal.id,
                postUserEmailChangeInitiateDto.newEmail,
                postUserEmailChangeInitiateDto.currentPassword,
            ),
        );
    }

    /**
     * Confirms the authenticated account’s email change and revokes its existing sessions.
     *
     * @param request HTTP method and matched route template.
     * @param idempotencyKey Validated logical request UUID v4.
     * @param principal The verified principal confirming the change
     * @param postUserEmailChangeConfirmDto The token delivered to the pending address
     * @throws {InvalidInputException} When the idempotency key or payload is invalid, or the proof or pending request is invalid, revoked, mismatched, consumed, or expired
     * @throws {AccessDeniedException} When the token belongs to another principal or the account is banned
     * @throws {ResourceNotFoundException} When the authenticated account no longer exists
     * @throws {ResourceConflictException} When the key belongs to a different request, or the operation conflicts with current state.
     * @throws {SystemException} When the loaded account violates the confirmation contract, or the queue does not accept every required job
     * @throws {DependencyUnavailableException} When a required database operation, including audit persistence, is unavailable
     */
    @Post('me/email/confirm')
    @HttpCode(HttpStatus.NO_CONTENT)
    @PrincipalOnly(PrincipalType.USER)
    @RateLimit(RateLimitPolicy.DEFAULT)
    @ApiBearerAuth()
    @ApiOperation({
        summary: 'Confirm current user email change',
        description:
            'Changes the email address and revokes sessions asynchronously. Sign in again with the new email address.',
    })
    @ApiIdempotencyKey()
    @ApiNoContentResponse({
        description: 'Email successfully changed.',
    })
    @ApiDefaultInvalidRequestResponse()
    @ApiDefaultUnauthenticatedResponse()
    @ApiDefaultAccessDeniedResponse()
    @ApiDefaultResourceNotFoundResponse()
    @ApiDefaultResourceConflictResponse()
    async confirmEmailChangeMe(
        @Req() request: FastifyRequest,
        @IdempotencyKey() idempotencyKey: string,
        @CurrentPrincipal() principal: Principal,
        @Body() postUserEmailChangeConfirmDto: PostUserEmailChangeConfirmDto,
    ) {
        await this.commandPipeline.execute(
            new ConfirmUserEmailChangeCommand(
                {
                    key: idempotencyKey,
                    canonicalValue: JSON.stringify([
                        request.method,
                        request.routeOptions.url!,
                        principal.id,
                        postUserEmailChangeConfirmDto.token,
                    ]),
                },
                principal.id,
                postUserEmailChangeConfirmDto.token,
            ),
        );
    }

    /**
     * Prepares the required avatar upload without persisting account state.
     *
     * @param postUserRegistrationInitiateDto Normalized registration form and avatar descriptor
     * @returns One signed PUT request and the proof accepted by registration
     * @throws {ResourceConflictException} When the email address is already in use
     * @throws {DependencyUnavailableException} When the primary database or storage is unavailable
     * @throws {SystemException} When storage authorization fails or the plan violates the avatar contract
     */
    @Post('registration/initiate')
    @HttpCode(HttpStatus.OK)
    @Public()
    @RateLimit(RateLimitPolicy.USER_REGISTRATION)
    @ApiOperation({
        summary: 'Prepare user registration',
        description:
            'Returns an avatar upload request and token. Upload within five minutes, then register within ten minutes using the token and the same registration details.',
    })
    @ApiOkResponse({
        type: ResponseSingleUploadInitiateDto,
        description: 'Avatar upload request and token.',
    })
    @ApiDefaultInvalidRequestResponse(RequestValidationMessage.PAYLOAD)
    @ApiDefaultResourceConflictResponse(ResourceConflictMessage.EMAIL_IN_USE)
    async initiateRegistration(
        @Body() postUserRegistrationInitiateDto: PostUserRegistrationInitiateDto,
    ): Promise<ResponseSingleUploadInitiateDto> {
        return plainToInstance(
            ResponseSingleUploadInitiateDto,
            await this.commandPipeline.execute(
                new InitiateUserRegistrationCommand(
                    postUserRegistrationInitiateDto.email,
                    postUserRegistrationInitiateDto.name,
                    postUserRegistrationInitiateDto.password,
                    postUserRegistrationInitiateDto.avatar,
                ),
            ),
        );
    }

    /**
     * Registers a pending user account with its uploaded avatar and queues activation. The 204 response confirms
     * the request was committed, not that the email was delivered; sign-in requires activation.
     *
     * @param request HTTP request providing the method and matched route template
     * @param idempotencyKey Validated UUID v4 identifying this logical request
     * @param postUserRegistrationDto The registration payload
     * @throws {InvalidInputException} When the idempotency key is absent or invalid, or the upload proof is invalid or expired, or the form or uploaded avatar differs from the proof
     * @throws {ResourceConflictException} When the key belongs to a different request or the identity or email already exists
     * @throws {DependencyUnavailableException} When storage or required database persistence is unavailable
     * @throws {SystemException} When storage authorization fails or the queue does not accept every job
     */
    @Post('registration/complete')
    @HttpCode(HttpStatus.NO_CONTENT)
    @Public()
    @RateLimit(RateLimitPolicy.USER_REGISTRATION)
    @ApiOperation({
        summary: 'Register user',
        description:
            'Creates an account using the registration details, uploaded avatar, and upload token. Email activation is required before signing in.',
    })
    @ApiIdempotencyKey()
    @ApiNoContentResponse({ description: 'Account created; activation pending.' })
    @ApiDefaultInvalidRequestResponse()
    @ApiDefaultResourceConflictResponse()
    async register(
        @Req() request: FastifyRequest,
        @IdempotencyKey() idempotencyKey: string,
        @Body() postUserRegistrationDto: PostUserRegistrationDto,
    ) {
        await this.commandPipeline.execute(
            new RegisterUserCommand(
                {
                    key: idempotencyKey,
                    canonicalValue: JSON.stringify([
                        request.method,
                        request.routeOptions.url!,
                        postUserRegistrationDto.email,
                        postUserRegistrationDto.name,
                        postUserRegistrationDto.password,
                        postUserRegistrationDto.avatar.sizeBytes,
                        postUserRegistrationDto.avatar.contentType,
                        postUserRegistrationDto.uploadToken,
                    ]),
                },
                postUserRegistrationDto.email,
                postUserRegistrationDto.name,
                postUserRegistrationDto.password,
                postUserRegistrationDto.avatar,
                postUserRegistrationDto.uploadToken,
            ),
        );
    }

    /**
     * Consumes emailed proof and the current password to activate a pending account.
     *
     * @param request HTTP method and matched route template.
     * @param idempotencyKey Validated logical request UUID v4.
     * @param postUserActivationDto The activation token and existing password
     * @throws {InvalidInputException} When the idempotency key or payload is invalid, the proof is invalid or expired, or the password is wrong
     * @throws {AccessDeniedException} When the account is banned
     * @throws {ResourceNotFoundException} When the verified proof refers to a missing account
     * @throws {ResourceConflictException} When the key belongs to a different request, or the operation conflicts with current state.
     * @throws {SystemException} When the loaded account violates the activation contract
     * @throws {DependencyUnavailableException} When required database or audit persistence is unavailable
     */
    @Post('activation/complete')
    @HttpCode(HttpStatus.NO_CONTENT)
    @Public()
    @RateLimit(RateLimitPolicy.USER_ACTIVATION)
    @ApiOperation({
        summary: 'Activate user account',
        description:
            'Activates the account using the emailed token and existing password. Request a new activation email if the link has expired.',
    })
    @ApiIdempotencyKey()
    @ApiNoContentResponse({
        description: 'Account successfully activated.',
    })
    @ApiDefaultInvalidRequestResponse()
    @ApiDefaultAccessDeniedResponse()
    @ApiDefaultResourceNotFoundResponse()
    @ApiDefaultResourceConflictResponse()
    async activate(
        @Req() request: FastifyRequest,
        @IdempotencyKey() idempotencyKey: string,
        @Body() postUserActivationDto: PostUserActivationDto,
    ) {
        await this.commandPipeline.execute(
            new ActivateUserCommand(
                {
                    key: idempotencyKey,
                    canonicalValue: JSON.stringify([
                        request.method,
                        request.routeOptions.url!,
                        postUserActivationDto.token,
                        postUserActivationDto.password,
                    ]),
                },
                postUserActivationDto.token,
                postUserActivationDto.password,
            ),
        );
    }

    /**
     * Returns the same 204 for eligible, unknown, and ineligible accounts so callers cannot use
     * this public route to discover account existence or activation status. A 204 confirms only
     * request handling, not email delivery; validation, concurrency, and infrastructure errors propagate.
     *
     * @param request HTTP request providing the method and matched route template
     * @param idempotencyKey Validated UUID v4 identifying this logical request
     * @param postUserActivationResendDto The account email address
     * @throws {InvalidInputException} When the idempotency key is absent or invalid, or request validation fails
     * @throws {ResourceConflictException} When the key belongs to a different request or the account changed concurrently
     * @throws {DependencyUnavailableException} When database, queue, or audit persistence is unavailable
     * @throws {SystemException} When pending metadata is incomplete or required jobs are not accepted
     */
    @Post('activation/resend')
    @HttpCode(HttpStatus.NO_CONTENT)
    @Public()
    @RateLimit(RateLimitPolicy.USER_ACTIVATION_RESEND)
    @ApiOperation({
        summary: 'Resend user activation email',
        description:
            'Requests a new activation email. The new link replaces earlier links and is valid for three days.',
    })
    @ApiIdempotencyKey()
    @ApiNoContentResponse({ description: 'Request accepted regardless of account existence or activation status.' })
    @ApiDefaultInvalidRequestResponse()
    @ApiDefaultResourceConflictResponse()
    async resendActivation(
        @Req() request: FastifyRequest,
        @IdempotencyKey() idempotencyKey: string,
        @Body() postUserActivationResendDto: PostUserActivationResendDto,
    ) {
        await this.commandPipeline.execute(
            new ResendUserActivationCommand(
                {
                    key: idempotencyKey,
                    canonicalValue: JSON.stringify([
                        request.method,
                        request.routeOptions.url!,
                        postUserActivationResendDto.email,
                    ]),
                },
                postUserActivationResendDto.email,
            ),
        );
    }

    /**
     * Bans a user account and revokes all of its active sessions.
     *
     * @param principal The verified principal imposing the ban
     * @param params The path parameters carrying the target user ID
     * @throws {ResourceNotFoundException} When the user does not exist
     * @throws {DependencyUnavailableException} When a required database operation, including audit persistence, is unavailable
     * @throws {ResourceConflictException} When persistence rejects a concurrent modification
     * @throws {SystemException} When an account or actor invariant is violated, or required jobs are not accepted
     */
    @Post(`${ROUTE_PARAM_ID}/ban`)
    @HttpCode(HttpStatus.NO_CONTENT)
    @Permissions(Permission.USER_ACCOUNT_BAN)
    @RateLimit(RateLimitPolicy.DEFAULT)
    @ApiBearerAuth()
    @ApiOperation({
        summary: 'Ban user',
        description: `Bans the account and revokes all active sessions. Requires the '${Permission.USER_ACCOUNT_BAN}' permission.`,
    })
    @ApiNoContentResponse({ description: 'User successfully banned.' })
    @ApiDefaultInvalidRequestResponse(RequestValidationMessage.PARAM)
    @ApiDefaultUnauthenticatedResponse()
    @ApiDefaultAccessDeniedResponse()
    @ApiDefaultResourceNotFoundResponse()
    @ApiDefaultResourceConflictResponse(ResourceConflictMessage.CONCURRENT_MODIFICATION)
    async ban(@CurrentPrincipal() principal: Principal, @Param() params: ParamIdDto) {
        await this.commandPipeline.execute(new BanUserCommand(params.id, principal));
    }

    /**
     * Lifts the ban on a user account.
     *
     * @param principal The verified principal lifting the ban
     * @param params The path parameters carrying the target user ID
     * @throws {ResourceNotFoundException} When the user does not exist
     * @throws {DependencyUnavailableException} When a required database operation, including audit persistence, is unavailable
     * @throws {ResourceConflictException} When persistence rejects a concurrent modification
     * @throws {SystemException} When an account or actor invariant is violated, or required jobs are not accepted
     */
    @Post(`${ROUTE_PARAM_ID}/unban`)
    @HttpCode(HttpStatus.NO_CONTENT)
    @Permissions(Permission.USER_ACCOUNT_BAN)
    @RateLimit(RateLimitPolicy.DEFAULT)
    @ApiBearerAuth()
    @ApiOperation({
        summary: 'Unban user',
        description: `Lifts the ban on the account. Requires the '${Permission.USER_ACCOUNT_BAN}' permission.`,
    })
    @ApiNoContentResponse({ description: 'User successfully unbanned.' })
    @ApiDefaultInvalidRequestResponse(RequestValidationMessage.PARAM)
    @ApiDefaultUnauthenticatedResponse()
    @ApiDefaultAccessDeniedResponse()
    @ApiDefaultResourceNotFoundResponse()
    @ApiDefaultResourceConflictResponse(ResourceConflictMessage.CONCURRENT_MODIFICATION)
    async unban(@CurrentPrincipal() principal: Principal, @Param() params: ParamIdDto) {
        await this.commandPipeline.execute(new UnbanUserCommand(params.id, principal));
    }

    /**
     * Replaces a user's permission set.
     *
     * @param principal The verified principal making the change
     * @param params The path parameters carrying the target user ID
     * @param putUserPermissionsDto The complete permission set the user should hold afterwards
     * @throws {ResourceNotFoundException} When the target user does not exist.
     * @throws {InvalidInputException} When the set holds a permission a user may not hold.
     * @throws {DependencyUnavailableException} When a required database operation, including audit persistence, is unavailable
     * @throws {ResourceConflictException} When persistence rejects a concurrent modification
     * @throws {SystemException} When an account or actor invariant is violated, or required jobs are not accepted
     */
    @Put(`${ROUTE_PARAM_ID}/permission`)
    @HttpCode(HttpStatus.NO_CONTENT)
    @Permissions(Permission.USER_PERMISSION_MANAGE)
    @RateLimit(RateLimitPolicy.DEFAULT)
    @ApiBearerAuth()
    @ApiOperation({
        summary: 'Replace user permissions',
        description: `Replaces the user's permissions; the affected user must refresh tokens to obtain the new set. Requires the '${Permission.USER_PERMISSION_MANAGE}' permission.`,
    })
    @ApiNoContentResponse({ description: 'Permissions successfully replaced.' })
    // Generic 400 on purpose: payload validation and a permission a user may not hold share the
    // status, so naming one cause would document the endpoint as if the other did not exist.
    @ApiDefaultInvalidRequestResponse()
    @ApiDefaultUnauthenticatedResponse()
    @ApiDefaultAccessDeniedResponse()
    @ApiDefaultResourceNotFoundResponse()
    @ApiDefaultResourceConflictResponse(ResourceConflictMessage.CONCURRENT_MODIFICATION)
    async replacePermissions(
        @CurrentPrincipal() principal: Principal,
        @Param() params: ParamIdDto,
        @Body() putUserPermissionsDto: PutUserPermissionsDto,
    ) {
        await this.commandPipeline.execute(
            new ReplaceUserPermissionsCommand(params.id, putUserPermissionsDto.permissions, principal),
        );
    }
}
