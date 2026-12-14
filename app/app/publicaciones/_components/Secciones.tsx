"use client";

/** La barra de secciones de Publicaciones: una sección por concepto, nunca mezclados. */
import Link from "next/link";
import { usePathname } from "next/navigation";

import { useT } from "@/hooks/i18n/useT";

export function Secciones() {
  const t = useT();
  const ruta = usePathname() ?? "";
  const secciones = [
    { href: "/app/publicaciones", texto: t("Hoje"), exacta: true },
    { href: "/app/publicaciones/resultados", texto: t("Resultados dos envios") },
    { href: "/app/publicaciones/marcas", texto: t("Marcas") },
    { href: "/app/publicaciones/campanas", texto: t("Campanhas") },
    { href: "/app/publicaciones/grupos", texto: t("Grupos") },
    { href: "/app/publicaciones/historial", texto: t("Histórico") },
    { href: "/app/publicaciones/configuracion", texto: t("Configuração") },
  ];
  return (
    <nav className="flex flex-wrap gap-1 border-b" aria-label={t("Seções de Publicações")}>
      {secciones.map((s) => {
        const activa = s.exacta ? ruta === s.href : ruta.startsWith(s.href);
        return (
          <Link
            key={s.href}
            href={s.href}
            aria-current={activa ? "page" : undefined}
            className={`border-b-2 px-4 py-2 text-sm ${activa ? "border-primary font-semibold" : "border-transparent text-muted-foreground hover:text-foreground"}`}
          >
            {s.texto}
          </Link>
        );
      })}
    </nav>
  );
}
