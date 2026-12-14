import { tituloDaTelaDoApp } from "@/lib/i18n/titulo-da-tela-do-app";

import { FichaDeGrupo } from "../../_components/FichaDeGrupo";

export const dynamic = "force-dynamic";
export const generateMetadata = () => tituloDaTelaDoApp((t) => t("Grupo"));

export default async function PublicacionesGrupoPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <FichaDeGrupo id={id} />;
}
