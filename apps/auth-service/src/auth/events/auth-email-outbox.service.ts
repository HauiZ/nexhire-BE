import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OutboxPayloadPreparer } from '@nexhire/infra';
import { EVENTS } from '@nexhire/shared';
import { DataSource, IsNull, MoreThan } from 'typeorm';
import { EmailVerification } from '../entities/email-verification.entity';
import { PasswordResetToken } from '../entities/password-reset-token.entity';

export interface AuthEmailEvent {
  email: string;
  fullName: string | null;
  token: string;
  expiresAt: string;
}

interface EncryptedEmailEvent {
  iv: string;
  tag: string;
  ciphertext: string;
}

@Injectable()
export class AuthEmailOutbox implements OutboxPayloadPreparer {
  constructor(
    private readonly config: ConfigService,
    private readonly dataSource: DataSource,
  ) {}

  protect(routingKey: string, event: AuthEmailEvent): EncryptedEmailEvent {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key(), iv);
    cipher.setAAD(Buffer.from(routingKey));
    const ciphertext = Buffer.concat([
      cipher.update(JSON.stringify(event), 'utf8'),
      cipher.final(),
    ]);
    return {
      iv: iv.toString('base64'),
      tag: cipher.getAuthTag().toString('base64'),
      ciphertext: ciphertext.toString('base64'),
    };
  }

  async prepare(routingKey: string, payload: unknown): Promise<unknown> {
    if (
      routingKey !== EVENTS.AUTH_EMAIL_VERIFICATION_REQUESTED &&
      routingKey !== EVENTS.AUTH_PASSWORD_RESET_REQUESTED
    ) {
      return payload;
    }
    const { iv, tag, ciphertext } = payload as EncryptedEmailEvent;
    const decipher = createDecipheriv('aes-256-gcm', this.key(), Buffer.from(iv, 'base64'));
    decipher.setAAD(Buffer.from(routingKey));
    decipher.setAuthTag(Buffer.from(tag, 'base64'));
    const event = JSON.parse(
      Buffer.concat([
        decipher.update(Buffer.from(ciphertext, 'base64')),
        decipher.final(),
      ]).toString('utf8'),
    ) as AuthEmailEvent;
    const tokenHash = createHash('sha256').update(event.token).digest('hex');
    const where = { email: event.email, tokenHash, expiresAt: MoreThan(new Date()) };
    const current =
      routingKey === EVENTS.AUTH_EMAIL_VERIFICATION_REQUESTED
        ? await this.dataSource
            .getRepository(EmailVerification)
            .existsBy({ ...where, verifiedAt: IsNull() })
        : await this.dataSource
            .getRepository(PasswordResetToken)
            .existsBy({ ...where, usedAt: IsNull() });
    return current ? event : undefined;
  }

  private key(): Buffer {
    const secret = this.config.getOrThrow<string>('authService.jwt.refreshSecret');
    return Buffer.from(hkdfSync('sha256', secret, '', 'nexhire/auth-email-outbox/v1', 32));
  }
}
