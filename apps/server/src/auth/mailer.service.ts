import { Inject, Injectable } from '@nestjs/common'
import { createTransport, type Transporter } from 'nodemailer'
import type { Logger } from 'pino'
import type { Config } from '../config/env'
import { CONFIG, LOGGER } from '../core/providers'

/** Optional e-mail (SMTP_URL + MAIL_FROM). Without it, reset links come from the server CLI. */
@Injectable()
export class MailerService {
  private transport: Transporter | null

  constructor(
    @Inject(CONFIG) private readonly config: Config,
    @Inject(LOGGER) private readonly log: Logger
  ) {
    this.transport = config.mailEnabled ? createTransport(config.SMTP_URL) : null
  }

  get enabled(): boolean {
    return this.transport !== null
  }

  async sendPasswordReset(to: string, link: string, minutes: number): Promise<boolean> {
    if (!this.transport) return false
    try {
      await this.transport.sendMail({
        from: this.config.MAIL_FROM,
        to,
        subject: 'Reset your NEXORA password',
        text: [
          'Someone asked to reset the password for your NEXORA account.',
          '',
          `Open this link within ${minutes} minutes to choose a new password:`,
          link,
          '',
          'If this wasn’t you, ignore this e-mail — your password stays the same.'
        ].join('\n')
      })
      return true
    } catch (err) {
      this.log.error({ err }, 'password reset e-mail failed')
      return false
    }
  }
}
