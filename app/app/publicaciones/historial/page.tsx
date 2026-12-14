import { tituloDaTelaDoApp } from "@/lib/i18n/titulo-da-tela-do-app";

import { PantallaHistorial } from "../_components/PantallaHistorial";

export const dynamic = "force-dynamic";
export const generateMetadata = () => tituloDaTelaDoApp((t) => t("Histórico"));

export default function PublicacionesHistorialPage() {
  return <PantallaHistorial />;
}
