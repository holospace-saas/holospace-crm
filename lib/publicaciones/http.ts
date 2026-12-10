import { fail } from "@/lib/api/wrappers";
import { logger } from "@/lib/logger";

import { PublicacionError, type CodigoDeErro } from "./servicio";

const STATUS: Record<CodigoDeErro, number> = {
  grupo_nao_encontrado: 404,
  grupo_desligado: 409,
  fonte_nao_encontrada: 404,
  destino_nao_encontrado: 404,
  destino_ja_existe: 409,
  campana_nao_encontrada: 404,
  campana_ja_existe: 409,
  horario_ocupado: 409,
  grupo_aprobacion_invalido: 422,
  contacto_nao_encontrado: 404,
  aprobador_ja_existe: 409,
  corrida_nao_encontrada: 404,
  corrida_nao_pendente: 409,
  fonte_ja_existe: 409,
  erro_ao_gravar: 500,
};

const MENSAJE: Record<CodigoDeErro, string> = {
  grupo_nao_encontrado: "El grupo no existe en esta organización.",
  grupo_desligado: "Primero encendé el grupo en Conexiones › Grupos.",
  fonte_nao_encontrada: "La fuente de contenido no existe en esta organización.",
  destino_nao_encontrado: "El destino no existe en esta organización.",
  destino_ja_existe: "Ese grupo ya es un destino de publicaciones.",
  campana_nao_encontrada: "La campaña no existe en esta organización.",
  campana_ja_existe: "Ya hay una campaña con ese nombre.",
  horario_ocupado: "Un grupo ya recibe otra campaña ese día a esa hora.",
  grupo_aprobacion_invalido: "El grupo de aprobación tiene que estar encendido en Conexiones › Grupos, ser del mismo número y no ser uno de los grupos donde se publica.",
  contacto_nao_encontrado: "El contacto no existe en esta organización.",
  aprobador_ja_existe: "Ese contacto ya aprueba este destino.",
  corrida_nao_encontrada: "La publicación no existe en esta organización.",
  corrida_nao_pendente: "Esa publicación ya no está esperando aprobación.",
  fonte_ja_existe: "Ya hay una fuente con esa dirección.",
  erro_ao_gravar: "No se pudo guardar. Probá de nuevo.",
};

/** Traduce el error del servicio a la respuesta de la API; cualquier otro error sube como 500 con el id de pedido. */
export function respuestaDeError(err: unknown, requestId: string): Response {
  if (err instanceof PublicacionError) return fail(err.code, MENSAJE[err.code], STATUS[err.code], { requestId });
  logger.error("publicaciones: error inesperado", { requestId, error: err instanceof Error ? err.message : String(err) });
  return fail("internal_error", MENSAJE.erro_ao_gravar, 500, { requestId });
}
