import { Injectable } from '@nestjs/common';
import { MailerService as NestMailerService } from '@nestjs-modules/mailer';
import { ConfigService } from '@nestjs/config';
import { Logger } from 'nestjs-pino';

/**
 * Mailer Service
 * Handles sending emails for various application events
 */
@Injectable()
export class MailerService {
  private readonly clientUrl: string;

  constructor(
    private readonly nestMailerService: NestMailerService,
    private readonly configService: ConfigService,
    private readonly logger: Logger,
  ) {
    this.clientUrl = this.configService.get<string>('CLIENT_URL')!;
  }

  /**
   * Send invitation email to new member
   */
  async sendInvitationEmail(
    email: string,
    inviteToken: string,
    inviterName: string,
    tenantName: string,
    tenantRole: string,
    expiresAt: Date,
    teamName?: string,
  ): Promise<void> {
    const invitationUrl = `${this.clientUrl}/invite/${inviteToken}`;

    this.logger.log(`Sending invitation email to ${email}`);

    try {
      await this.nestMailerService.sendMail({
        to: email,
        subject: `You're invited to join ${tenantName} on OfficeSync`,
        template: 'invitation',
        context: {
          inviterName,
          tenantName,
          invitationUrl,
          expiresAt: expiresAt.toLocaleDateString('en-US', {
            year: 'numeric',
            month: 'long',
            day: 'numeric',
          }),
          tenantRole: this.formatRole(tenantRole),
          teamName: teamName || null,
          hasTeam: Boolean(teamName),
        },
      });

      this.logger.log(`Invitation email sent successfully to ${email}`);
    } catch (error) {
      this.logger.error(`Failed to send invitation email to ${email}`, error);
      throw error;
    }
  }

  /**
   * Send a passwordless magic-link sign-in email to a guest (EPIC-02, STORY-014).
   * The raw token is embedded in the link and never persisted (only its hash is).
   */
  async sendGuestMagicLinkEmail(email: string, rawToken: string, expiresAt: Date): Promise<void> {
    const magicLinkUrl = `${this.clientUrl}/guest/${rawToken}`;

    this.logger.log(`Sending guest magic-link email to ${email}`);

    try {
      await this.nestMailerService.sendMail({
        to: email,
        subject: 'Your OfficeSync sign-in link',
        template: 'guest-magic-link',
        context: {
          magicLinkUrl,
          expiresAt: expiresAt.toLocaleString('en-US', {
            year: 'numeric',
            month: 'long',
            day: 'numeric',
            hour: 'numeric',
            minute: '2-digit',
          }),
        },
      });

      this.logger.log(`Guest magic-link email sent successfully to ${email}`);
    } catch (error) {
      this.logger.error(`Failed to send guest magic-link email to ${email}`, error);
      throw error;
    }
  }

  /**
   * Notify a newly-provisioned guest that they can sign in (EPIC-02, STORY-016).
   * Points at the passwordless sign-in page — the guest requests their own
   * magic link there, so no token is emailed unsolicited.
   */
  async sendGuestInviteEmail(email: string, inviterName: string, tenantName: string): Promise<void> {
    const signInUrl = `${this.clientUrl}/guest`;

    this.logger.log(`Sending guest invite email to ${email}`);

    try {
      await this.nestMailerService.sendMail({
        to: email,
        subject: `You've been added as a guest on ${tenantName}`,
        template: 'guest-invite',
        context: { inviterName, tenantName, signInUrl },
      });
      this.logger.log(`Guest invite email sent successfully to ${email}`);
    } catch (error) {
      this.logger.error(`Failed to send guest invite email to ${email}`, error);
      throw error;
    }
  }

  /**
   * Format role for display in email
   */
  private formatRole(role: string): string {
    return role.charAt(0).toUpperCase() + role.slice(1);
  }
}
