import { tituloDaTelaDoApp } from "@/lib/i18n/titulo-da-tela-do-app";

import { PantallaConfiguracion } from "../_components/PantallaConfiguracion";

export const dynamic = "force-dynamic";
export const generateMetadata = () => tituloDaTelaDoApp((t) => t("Configuração"));

export default function PublicacionesConfiguracionPage() {
  return <PantallaConfiguracion />;
}
