import { ApiProperty } from '@nestjs/swagger';
import { IsEmail, IsNotEmpty, IsString, registerDecorator, MaxLength } from 'class-validator';
import type { ValidationArguments, ValidationOptions } from 'class-validator';

import { validateBackofficePassword } from '../../backoffice-password.util';
import { BACKOFFICE_ROLE_PERMISSIONS } from '../../backoffice-permissions.constants';
import type { BackofficePermission } from '../../backoffice-permissions.constants';
import type { BackofficeRole } from '../../schema/backoffice-user.schema';

/**
 * Delegates to {@link validateBackofficePassword} rather than re-encoding the 12-128 /
 * 3-of-4 policy as a class-validator regex (EPIC-06, STORY-037). The CLI
 * (`backoffice:set-password`) and this DTO must never be able to drift on what counts
 * as an acceptable password — both call the same function.
 */
function IsBackofficePasswordPolicy(validationOptions?: ValidationOptions) {
  return function (object: object, propertyName: string): void {
    registerDecorator({
      name: 'isBackofficePasswordPolicy',
      target: object.constructor,
      propertyName,
      options: validationOptions,
      validator: {
        validate(value: unknown): boolean {
          return typeof value === 'string' && validateBackofficePassword(value).valid;
        },
        defaultMessage(args: ValidationArguments): string {
          return typeof args.value === 'string'
            ? (validateBackofficePassword(args.value).message ?? 'Password does not meet the policy')
            : 'newPassword must be a string';
        },
      },
    });
  };
}

/**
 * `POST /back-office/auth/login` request body (EPIC-06, STORY-037).
 *
 * Deliberately carries no password-strength validator: applying the policy here would
 * reject a legacy password that predates a policy tightening and would let a caller
 * infer the policy from which login attempts get rejected as "too weak" versus "wrong
 * password". Strength is only enforced where a password is *set*
 * ({@link BackOfficeChangePasswordDto}).
 */
export class BackOfficeLoginDto {
  @ApiProperty({ description: 'Staff email address (case-insensitive)', example: 'ops@officesync.internal' })
  @IsEmail()
  email: string;

  @ApiProperty({ description: 'Staff password' })
  @IsString()
  @IsNotEmpty()
  // A length cap, but no strength rule (see the class doc). Without it, every attempt hashes
  // an attacker-sized input at full Argon2id cost — ~19 MiB and tens of milliseconds each —
  // which is a cheap way to exhaust the server. 128 matches the policy's own maximum, so no
  // password the policy permits is ever rejected here.
  @MaxLength(128)
  password: string;
}

/** `POST /back-office/auth/refresh` request body. */
export class BackOfficeRefreshDto {
  @ApiProperty({ description: 'Back-office refresh token (signed with BACKOFFICE_REFRESH_SECRET)' })
  @IsString()
  @IsNotEmpty()
  refreshToken: string;
}

/** `POST /back-office/auth/change-password` request body. */
export class BackOfficeChangePasswordDto {
  @ApiProperty({ description: 'Current password, verified before rotation' })
  @IsString()
  @IsNotEmpty()
  currentPassword: string;

  @ApiProperty({
    description:
      'New password: 12-128 characters, at least 3 of lowercase/uppercase/digit/symbol. ' +
      'Must differ from the current password.',
  })
  @IsString()
  @IsNotEmpty()
  @IsBackofficePasswordPolicy()
  newPassword: string;
}

/**
 * Staff identity + resolved permissions, shared by the `login` response and
 * `GET /back-office/auth/me`. Permissions are always resolved from the static role
 * map (`permissionsForRole`), never stored per-user.
 */
export class BackOfficeProfileDto {
  @ApiProperty({ description: 'Staff member id' })
  id: string;

  @ApiProperty({ description: 'Staff member email (lowercased)' })
  email: string;

  @ApiProperty({ description: 'Staff member full name' })
  fullName: string;

  @ApiProperty({ description: 'Back-office role', enum: Object.keys(BACKOFFICE_ROLE_PERMISSIONS) })
  role: BackofficeRole;

  @ApiProperty({ description: 'Resolved permissions for the role', type: [String] })
  permissions: readonly BackofficePermission[];
}

/** `POST /back-office/auth/login` and `POST /back-office/auth/refresh` response body. */
export class BackOfficeSessionResponseDto {
  @ApiProperty({ description: 'Back-office access token (BACKOFFICE_JWT_SECRET, typ: "backoffice")' })
  accessToken: string;

  @ApiProperty({ description: 'Back-office refresh token (BACKOFFICE_REFRESH_SECRET)' })
  refreshToken: string;

  @ApiProperty({ description: 'Access token lifetime in seconds' })
  expiresIn: number;

  @ApiProperty({ description: 'Whether the staff member must change their password before continuing' })
  mustChangePassword: boolean;

  @ApiProperty({ description: 'Authenticated staff profile', type: BackOfficeProfileDto })
  profile: BackOfficeProfileDto;
}
