import { tituloDaTelaDoApp } from "@/lib/i18n/titulo-da-tela-do-app";

import { accesoAPublicaciones } from "../_components/acceso";
import { PantallaMarcas } from "../_components/PantallaMarcas";

export const dynamic = "force-dynamic";
export const generateMetadata = () => tituloDaTelaDoApp((t) => t("Marcas"));

export default async function PublicacionesMarcasPage() {
  const { esAdmin } = await accesoAPublicaciones();
  return <PantallaMarcas puedeConectar={esAdmin} />;
}
