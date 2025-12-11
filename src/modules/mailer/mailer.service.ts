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
   * Format role for display in email
   */
  private formatRole(role: string): string {
    return role.charAt(0).toUpperCase() + role.slice(1);
  }
}
