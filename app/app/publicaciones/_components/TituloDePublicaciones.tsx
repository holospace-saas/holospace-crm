"use client";

import { useT } from "@/hooks/i18n/useT";

export function TituloDePublicaciones() {
  const t = useT();
  return (
    <header>
      <h1 className="text-2xl font-semibold tracking-tight">{t("Publicações em grupos")}</h1>
      <p className="text-sm text-muted-foreground">{t("Promoções programadas para grupos de WhatsApp, aprovadas antes de sair. Preços sim, estoque nunca.")}</p>
    </header>
  );
}
