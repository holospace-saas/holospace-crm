"use client";

/**
 * CAMPAÑAS: una campaña = un contenido, su horario de la semana y sus grupos. Dos vistas de lo
 * mismo: Lista (para editar) y Semana (calendario de solo lectura, para ver la semana entera).
 */
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useT } from "@/hooks/i18n/useT";
import { grillaDeHorarios, resumenDeHorario } from "@/lib/publicaciones/plan";

import { api, Encabezado, Etiqueta, hhmm, nombreDelDia, nombreDelDiaLargo, nombreDelFormato, nombreDelTipo, selector, type Campana, type Marca } from "./comun";

/** Un color por marca, en el orden en que se conectaron (la Semana se lee por color). */
const COLORES = ["bg-blue-100 text-blue-950", "bg-violet-100 text-violet-950", "bg-emerald-100 text-emerald-950", "bg-amber-100 text-amber-950"];

export function PantallaCampanas() {
  const t = useT();
  const [campanas, setCampanas] = useState<Campana[] | null>(null);
  const [marcas, setMarcas] = useState<Marca[]>([]);
  const [vista, setVista] = useState<"lista" | "semana">("lista");
  const [filtro, setFiltro] = useState("");
  const [erro, setErro] = useState(false);

  useEffect(() => {
    Promise.all([api<Campana[]>("/api/v1/publicaciones/campanas"), api<Marca[]>("/api/v1/publicaciones/fuentes")])
      .then(([c, m]) => {
        setCampanas(c);
        setMarcas(m);
      })
      .catch(() => setErro(true));
  }, []);

  const color = useMemo(() => new Map(marcas.map((m, i) => [m.id, COLORES[i % COLORES.length]!])), [marcas]);
  const nombreDeMarca = (id: string | null) => marcas.find((m) => m.id === id)?.name ?? "";

  if (erro) return <p className="text-sm text-destructive">{t("Não foi possível carregar as publicações.")}</p>;
  if (!campanas) return <p className="text-sm text-muted-foreground">{t("Carregando…")}</p>;

  const visibles = campanas.filter((c) => !filtro || c.source_id === filtro).sort((a, b) => a.name.localeCompare(b.name));

  return (
    <div className="space-y-4">
      <Encabezado titulo={t("Campanhas")} bajada={t("Uma campanha = um conteúdo, o horário da semana e os grupos.")}>
        <Button asChild>
          <Link href="/app/publicaciones/campanas/nueva">{t("Nova campanha")}</Link>
        </Button>
      </Encabezado>
      <div className="flex flex-wrap items-center gap-3">
        <div className="inline-flex rounded-md border p-0.5">
          <Button size="sm" variant={vista === "lista" ? "secondary" : "ghost"} onClick={() => setVista("lista")}>{t("Lista")}</Button>
          <Button size="sm" variant={vista === "semana" ? "secondary" : "ghost"} onClick={() => setVista("semana")}>{t("Semana")}</Button>
        </div>
        <label className="flex items-center gap-2 text-sm">
          {t("Marca")}:
          <select className={selector} value={filtro} onChange={(e) => setFiltro(e.target.value)}>
            <option value="">{t("Todas")}</option>
            {marcas.map((m) => (<option key={m.id} value={m.id}>{m.name}</option>))}
          </select>
        </label>
      </div>

      {visibles.length === 0 && <p className="text-sm text-muted-foreground">{t("Ainda não há campanhas.")}</p>}

      {vista === "lista" && visibles.length > 0 && (
        <Card className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-muted-foreground">
              <tr className="border-b">
                <th className="p-3 font-medium">{t("Campanha")}</th>
                <th className="p-3 font-medium">{t("Envios")}</th>
                <th className="p-3 font-medium">{t("Conteúdo")}</th>
                <th className="p-3 font-medium">{t("Quando")}</th>
                <th className="p-3 font-medium">{t("Grupos")}</th>
                <th className="p-3 font-medium">{t("Estado")}</th>
                <th className="p-3" />
              </tr>
            </thead>
            <tbody>
              {visibles.map((c) => (
                <tr key={c.id} className="border-b align-top last:border-0">
                  <td className="p-3 font-medium">{c.name}</td>
                  <td className="whitespace-nowrap p-3">{c.slots.length} {t("por semana")}</td>
                  <td className="p-3">{nombreDelTipo(t, c.content_type)} · {nombreDelFormato(t, c.format)}</td>
                  <td className="p-3">{resumenDeHorario(c.slots, (n) => nombreDelDia(t, n), c.content_type === "product_n")}</td>
                  <td className="p-3">{c.targets.length}</td>
                  <td className="p-3"><Etiqueta tono={c.paused ? "espera" : "ok"}>{c.paused ? t("Pausada") : t("Ativa")}</Etiqueta></td>
                  <td className="p-3 text-right">
                    <Button asChild size="sm" variant="outline">
                      <Link href={`/app/publicaciones/campanas/${c.id}`}>{t("Editar")}</Link>
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}

      {vista === "semana" && visibles.length > 0 && (
        <>
          <Card className="overflow-x-auto">
            <table className="w-full table-fixed text-xs">
              <thead>
                <tr className="border-b text-left text-muted-foreground">
                  <th className="w-16 p-2 font-medium">{t("Hora")}</th>
                  {[1, 2, 3, 4, 5, 6, 7].map((d) => (<th key={d} className="p-2 font-medium">{nombreDelDiaLargo(t, d)}</th>))}
                </tr>
              </thead>
              <tbody>
                {[...new Set(visibles.flatMap((c) => c.slots.map((s) => hhmm(s.local_time))))].sort().map((hora) => (
                  <tr key={hora} className="border-b align-top last:border-0">
                    <td className="p-2 tabular-nums text-muted-foreground">{hora}</td>
                    {[1, 2, 3, 4, 5, 6, 7].map((d) => (
                      <td key={d} className="space-y-1 p-1">
                        {visibles.flatMap((c) =>
                          grillaDeHorarios(c.slots)
                            .filter((f) => f.hora === hora && f.dias.has(d))
                            .map((f) => (
                              <Link key={c.id} href={`/app/publicaciones/campanas/${c.id}`} className={`block rounded-md px-2 py-1 hover:opacity-80 ${color.get(c.source_id ?? "") ?? "bg-muted"} ${c.paused ? "opacity-50" : ""}`}>
                                <div className="font-medium">{nombreDeMarca(c.source_id)}</div>
                                <div>{c.name.split(" · ").slice(1).join(" · ") || c.name}{c.content_type === "product_n" ? ` (${f.dias.get(d) ?? 1})` : ""}</div>
                              </Link>
                            )),
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
          <p className="text-xs text-muted-foreground">{t("Só leitura: toque numa campanha para editá-la. Cada cor é uma marca; o número entre parênteses é o produto que sai nesse dia; apagada = pausada.")}</p>
        </>
      )}
    </div>
  );
}
