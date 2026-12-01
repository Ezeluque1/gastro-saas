import { logger } from '../logger/index.js';

/**
 * Envio de email, detras de una interfaz propia.
 *
 * El documento decide Resend como proveedor, solo para el Dueno: link de
 * activacion, codigo de recuperacion y aviso de cambio de clave. Pero mandar de
 * verdad necesita un dominio verificado, y eso llega con la Fase 8. Hasta
 * entonces la implementacion `LoggingEmailSender` registra el mensaje y no lo
 * envia, lo que alcanza para desarrollar y probar el flujo completo.
 *
 * Que sea una interfaz y no una llamada directa al SDK es lo que permite
 * cambiar el proveedor sin tocar ningun caso de uso, y probar sin red.
 *
 * docs/Backend: "Decision: Resend" y "Recuperacion de contrasena".
 */

export interface EmailMessage {
  readonly to: string;
  readonly subject: string;
  /** Texto plano. El MVP no manda HTML: no hace falta y es una superficie menos. */
  readonly text: string;
}

export interface EmailSender {
  /**
   * Manda el mensaje.
   *
   * Se llama DESPUES de confirmar la transaccion (ver `afterCommit` en
   * `shared/http/route-context.ts`): un codigo de recuperacion enviado para una
   * fila que despues se revierte es un codigo que no sirve.
   */
  send(message: EmailMessage): Promise<void>;
}

/**
 * Registra el mensaje en el log en vez de enviarlo.
 *
 * Es la implementacion vigente hasta que haya dominio verificado. Deja el
 * cuerpo completo en el log a proposito: es la unica forma de completar el
 * flujo de recuperacion en desarrollo y en las pruebas manuales. Cuando entre
 * el proveedor real, el cuerpo deja de registrarse.
 */
export class LoggingEmailSender implements EmailSender {
  send(message: EmailMessage): Promise<void> {
    logger.info(
      { to: message.to, subject: message.subject, text: message.text },
      'Email no enviado (sin proveedor todavia): se registra el contenido',
    );

    return Promise.resolve();
  }
}
