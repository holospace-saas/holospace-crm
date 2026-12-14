import { tituloDaTelaDoApp } from "@/lib/i18n/titulo-da-tela-do-app";

import { PantallaGrupos } from "../_components/PantallaGrupos";

export const dynamic = "force-dynamic";
export const generateMetadata = () => tituloDaTelaDoApp((t) => t("Grupos"));

export default function PublicacionesGruposPage() {
  return <PantallaGrupos />;
}
