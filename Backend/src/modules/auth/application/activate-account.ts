import type { Tx } from '../../../shared/db/index.js';
import { ValidationError } from '../../../shared/errors/index.js';
import type { SessionRepository } from '../domain/session.repository.js';

/**
 * Caso de uso: activar la cuenta con el link de un solo uso.
 *
 * Reemplaza a mandarle una clave temporal al Dueno: con un link, el
 * administrador que dio de alta el local nunca conoce su clave.
 *
 * El mismo link verifica el email, y eso es lo que despues le permite
 * recuperar la clave por su cuenta.
 *
 * docs/Backend: "Alta de locales" (punto 4) y "Recuperacion de contrasena".
 */

export interface ActivateDeps {
  readonly sessions: SessionRepository;
  readonly hashPassword: (password: string) => Promise<string>;
  readonly hashToken: (token: string) => string;
}

/**
 * Un token invalido, vencido o ya usado da SIEMPRE el mismo error.
 *
 * No se distingue a proposito: distinguir "vencido" de "inexistente" le
 * confirmaria a alguien con un link filtrado que el link era real.
 */
function tokenInvalido(): ValidationError {
  return new ValidationError(
    [
      {
        pointer: '/token',
        code: 'invalid_activation_token',
        detail: 'El link de activacion no es valido o ya se uso.',
      },
    ],
    'El link de activacion no es valido o ya se uso. Pedi uno nuevo.',
  );
}

export function makeActivateAccount(deps: ActivateDeps) {
  return async function activateAccount(
    tx: Tx,
    input: { token: string; password: string },
    now = new Date(),
  ): Promise<{ userId: string }> {
    // Se busca por el HASH: el token en claro no esta en la base.
    const tokenHash = deps.hashToken(input.token);
    const user = await deps.sessions.findUserByActivationTokenHash(tx, tokenHash);

    if (user === null) throw tokenInvalido();

    if (
      user.activationExpiresAt === null ||
      user.activationExpiresAt.getTime() <= now.getTime()
    ) {
      throw tokenInvalido();
    }

    const passwordHash = await deps.hashPassword(input.password);

    // El update esta condicionado a que el token siga puesto, asi que dos
    // activaciones con el mismo link no pueden pasar las dos: la segunda
    // cambia 0 filas.
    const changed = await deps.sessions.activateUser(tx, {
      userId: user.id,
      passwordHash,
      verifyEmail: true,
    });

    if (changed === 0) throw tokenInvalido();

    return { userId: user.id };
  };
}

export type ActivateAccount = ReturnType<typeof makeActivateAccount>;
