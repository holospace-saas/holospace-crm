import { notFound, redirect } from "next/navigation";

import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { ROLE_RANK } from "@/lib/auth/types";
import { capacidadesDaOrganizacao } from "@/lib/organizacao/capacidades";
import { createAdminClient } from "@/lib/supabase/admin";

import { PanelDePublicaciones } from "./_components/PanelDePublicaciones";

import { tituloDaTelaDoApp } from "@/lib/i18n/titulo-da-tela-do-app";
export const dynamic = "force-dynamic";
export const generateMetadata = () => tituloDaTelaDoApp((t) => t("Publicações"));

export default async function PublicacionesPage() {
  const user = await requireAuth();
  const activeOrg = await resolveActiveOrg(user);
  if (!activeOrg) redirect("/app");
  if (ROLE_RANK[activeOrg.role] < ROLE_RANK.manager) redirect("/403");
  // Módulo por cliente: sem a capacidade (que só a plataforma liga) a tela não existe.
  const capacidades = await capacidadesDaOrganizacao(createAdminClient(), activeOrg.orgId);
  if (!capacidades.includes("publicaciones")) notFound();

  return <PanelDePublicaciones podeCriarFonte={ROLE_RANK[activeOrg.role] >= ROLE_RANK.admin} />;
}
