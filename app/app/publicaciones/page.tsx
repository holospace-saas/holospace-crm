import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";

import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { ROLE_RANK } from "@/lib/auth/types";
import { funcionActiva } from "@/lib/publicaciones/servicio";
import { createAdminClient } from "@/lib/supabase/admin";

import { PanelDePublicaciones } from "./_components/PanelDePublicaciones";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Publicações" };

export default async function PublicacionesPage() {
  const user = await requireAuth();
  const activeOrg = await resolveActiveOrg(user);
  if (!activeOrg) redirect("/app");
  if (ROLE_RANK[activeOrg.role] < ROLE_RANK.manager) redirect("/403");

  const { data } = await createAdminClient().from("organizations").select("settings").eq("id", activeOrg.orgId).maybeSingle();
  const ativa = funcionActiva(data?.settings);
  // Função desligada: só quem administra a vê, para poder ligá-la; os demais não encontram a tela.
  const podeLigar = ROLE_RANK[activeOrg.role] >= ROLE_RANK.admin;
  if (!ativa && !podeLigar) notFound();

  return <PanelDePublicaciones funcionActiva={ativa} podeLigar={podeLigar} />;
}
