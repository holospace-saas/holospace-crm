import { notFound, redirect } from "next/navigation";

import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { ROLE_RANK } from "@/lib/auth/types";
import { capacidadesDaOrganizacao } from "@/lib/organizacao/capacidades";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * La puerta de toda pantalla de Publicaciones: sesión, gerente o más, y el módulo encendido para la
 * organización (sin la capacidad, que solo la plataforma enciende, la pantalla no existe).
 * Devuelve si quien entra es administrador (conectar una marca es solo de administrador).
 */
export async function accesoAPublicaciones(): Promise<{ esAdmin: boolean }> {
  const user = await requireAuth();
  const activeOrg = await resolveActiveOrg(user);
  if (!activeOrg) redirect("/app");
  if (ROLE_RANK[activeOrg.role] < ROLE_RANK.manager) redirect("/403");
  const capacidades = await capacidadesDaOrganizacao(createAdminClient(), activeOrg.orgId);
  if (!capacidades.includes("publicaciones")) notFound();
  return { esAdmin: ROLE_RANK[activeOrg.role] >= ROLE_RANK.admin };
}
