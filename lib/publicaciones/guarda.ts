import { assertUrlDeMidiaSegura } from "@/lib/messaging/media/url-de-midia-externa";

/**
 * La guarda de direcciones de todo lo que el módulo pide a un sitio (contenido y piezas).
 *
 * Solo para desarrollar en una máquina: con `PUBLICACIONES_PERMITIR_LOCAL=1` y fuera de
 * producción, el módulo puede leer un sitio en `localhost`/`127.0.0.1` (el WordPress local del
 * cliente). Apagado por defecto y ignorado cuando `NODE_ENV` es `production`: en una instalación
 * real la guarda es siempre la completa.
 */
export async function asegurarDireccionDelSitio(url: string): Promise<void> {
  if (process.env.NODE_ENV !== "production" && process.env.PUBLICACIONES_PERMITIR_LOCAL === "1") {
    try {
      const h = new URL(url).hostname;
      if (h === "localhost" || h === "127.0.0.1") return;
    } catch {
      /* la guarda completa decide */
    }
  }
  await assertUrlDeMidiaSegura(url);
}
