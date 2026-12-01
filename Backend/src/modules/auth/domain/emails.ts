/**
 * Textos de los emails de autenticacion.
 *
 * Estan en `domain/` porque son parte del contrato con el usuario y no tienen
 * nada de infraestructura: son funciones puras que devuelven asunto y cuerpo.
 * Quien los manda es `shared/email`, y quien decide cuando es el caso de uso.
 *
 * El tono es el de un local chico hablandole a su gente, sin jerga.
 *
 * docs/Backend: "Recuperacion de contrasena y cierre de sesiones".
 */

export interface EmailBody {
  readonly subject: string;
  readonly text: string;
}

/**
 * Aviso de que la clave cambio.
 *
 * No es informativo nada mas: es la senal que le permite al Dueno darse cuenta
 * de que alguien entro a su cuenta, asi que se manda incluso cuando el cambio
 * fue legitimo. Por eso dice que hacer si no fue el.
 */
export function passwordChangedEmail(args: {
  name: string;
  tenantName: string;
}): EmailBody {
  return {
    subject: `Tu contrasena de ${args.tenantName} cambio`,
    text: [
      `Hola ${args.name},`,
      '',
      `La contrasena de tu cuenta de ${args.tenantName} se acaba de cambiar.`,
      'Las demas sesiones abiertas se cerraron.',
      '',
      'Si fuiste vos, no hace falta que hagas nada.',
      'Si no fuiste vos, entra con tu clave nueva y avisale a quien administra el local.',
    ].join('\n'),
  };
}
