import { Inject, Injectable, Logger } from '@nestjs/common';
import { createTransport, Transporter } from 'nodemailer';
import { isLocale, type Locale } from '@crm/shared';
import { ENV, Env } from '../../config/env';
import { MailTemplate, renderMail } from './templates';

export interface SentMail { to: string; subject: string; text: string; template: MailTemplate['kind'] }

/**
 * Sends transactional e-mail. Transport is chosen by MAIL_TRANSPORT:
 *  smtp   — real delivery through SMTP_URL (required in production);
 *  log    — development: the message (with its link) is printed to the API log;
 *  memory — automated tests: messages are kept in memory for assertions.
 */
@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);
  private readonly transporter?: Transporter;
  /** Only filled with MAIL_TRANSPORT=memory (tests). */
  readonly sent: SentMail[] = [];

  constructor(@Inject(ENV) private readonly env: Env) {
    if (env.MAIL_TRANSPORT === 'smtp') this.transporter = createTransport(env.SMTP_URL);
  }

  async send(to: string, locale: string, template: MailTemplate): Promise<void> {
    const loc: Locale = isLocale(locale) ? locale : 'uk';
    const mail = renderMail(template, loc);
    switch (this.env.MAIL_TRANSPORT) {
      case 'smtp':
        await this.transporter!.sendMail({ from: this.env.MAIL_FROM, to, subject: mail.subject, text: mail.text, html: mail.html });
        return;
      case 'memory':
        this.sent.push({ to, subject: mail.subject, text: mail.text, template: template.kind });
        return;
      case 'log':
        this.logger.log(`[dev mail] to=${to} subject="${mail.subject}"\n${mail.text}`);
        return;
    }
  }

  /** Sending must not break the main action (e.g. an invitation is still created and its link can be copied). */
  async trySend(to: string, locale: string, template: MailTemplate): Promise<boolean> {
    try {
      await this.send(to, locale, template);
      return true;
    } catch (e) {
      this.logger.error(`Failed to send ${template.kind} to ${to}: ${(e as Error).message}`);
      return false;
    }
  }
}
