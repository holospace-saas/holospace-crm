import { tituloDaTelaDoApp } from "@/lib/i18n/titulo-da-tela-do-app";

import { PantallaHoy } from "./_components/PantallaHoy";

export const dynamic = "force-dynamic";
export const generateMetadata = () => tituloDaTelaDoApp((t) => t("Publicações"));

export default function PublicacionesHoyPage() {
  return <PantallaHoy />;
}
