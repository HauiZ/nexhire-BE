import { HttpException, Injectable } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';

/**
 * Gateway-level auth: if a valid JWT is present, attach the user (so identity
 * headers can be forwarded). Missing or invalid credentials stay anonymous.
 * A signed but revoked token is rejected before forwarding.
 */
@Injectable()
export class OptionalJwtAuthGuard extends AuthGuard('jwt') {
  handleRequest<TUser = unknown>(err: unknown, user: TUser): TUser {
    if (err instanceof HttpException) throw err;
    return (user ?? null) as TUser;
  }
}
