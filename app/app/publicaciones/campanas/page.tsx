import { tituloDaTelaDoApp } from "@/lib/i18n/titulo-da-tela-do-app";

import { PantallaCampanas } from "../_components/PantallaCampanas";

export const dynamic = "force-dynamic";
export const generateMetadata = () => tituloDaTelaDoApp((t) => t("Campanhas"));

export default function PublicacionesCampanasPage() {
  return <PantallaCampanas />;
}
