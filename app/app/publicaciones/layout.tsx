import type { ReactNode } from "react";

import { accesoAPublicaciones } from "./_components/acceso";
import { Secciones } from "./_components/Secciones";
import { TituloDePublicaciones } from "./_components/TituloDePublicaciones";

export const dynamic = "force-dynamic";

/** Publicaciones a grupos: Hoy, Marcas, Campañas, Grupos, Historial y Configuración, cada una en su pantalla. */
export default async function PublicacionesLayout({ children }: { children: ReactNode }) {
  await accesoAPublicaciones();
  return (
    <div className="space-y-5 p-6">
      <TituloDePublicaciones />
      <Secciones />
      {children}
    </div>
  );
}
