import { tituloDaTelaDoApp } from "@/lib/i18n/titulo-da-tela-do-app";

import { PantallaResultados } from "../_components/PantallaResultados";

export const dynamic = "force-dynamic";
export const generateMetadata = () => tituloDaTelaDoApp((t) => t("Resultados dos envios"));

export default function PublicacionesResultadosPage() {
  return <PantallaResultados />;
}
