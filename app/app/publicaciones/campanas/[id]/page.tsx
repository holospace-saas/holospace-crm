import { tituloDaTelaDoApp } from "@/lib/i18n/titulo-da-tela-do-app";

import { FichaDeCampana } from "../../_components/FichaDeCampana";

export const dynamic = "force-dynamic";
export const generateMetadata = () => tituloDaTelaDoApp((t) => t("Campanha"));

/** `/campanas/nueva` crea; `/campanas/<id>` edita; `?duplicar=<id>` arranca una nueva copiando otra. */
export default async function PublicacionesCampanaPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ duplicar?: string }> }) {
  const { id } = await params;
  const { duplicar } = await searchParams;
  return <FichaDeCampana id={id === "nueva" ? null : id} duplicarDe={id === "nueva" ? (duplicar ?? null) : null} />;
}
