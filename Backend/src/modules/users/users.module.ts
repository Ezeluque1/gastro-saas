import { UsersService } from './application/users.service.js';
import { PrismaUserRepository } from './infrastructure/prisma-user.repository.js';

/**
 * Configuracion del modulo `users`.
 *
 * Unico lugar donde `application/` e `infrastructure/` se encuentran.
 */
export interface UsersModule {
  readonly service: UsersService;
}

export function createUsersModule(): UsersModule {
  return { service: new UsersService(new PrismaUserRepository()) };
}

export const usersModule = createUsersModule();
