"use client";

/**
 * HISTORIAL: un renglón por cosa que pasó, con quién y cuándo. Lo que hizo una persona (frenar,
 * reanudar, aprobar en pantalla, editar) y lo que hizo el sistema (vista previa, OK por WhatsApp,
 * envío, lo que no salió y por qué). Sirve para responder «¿por qué no salió?».
 */
import { useEffect, useState } from "react";

import { Card } from "@/components/ui/card";
import { useT } from "@/hooks/i18n/useT";

import { api, diaYHora, Encabezado, Etiqueta, selector, type Marca, type Tono, type Traductor } from "./comun";

type Tipo = "enviada" | "aprobada" | "rechazada" | "no_salio" | "vista_previa" | "frenada" | "reanudada" | "regla" | "campana" | "grupo" | "configuracion";
type Evento = { cuando: string; marcaId: string | null; tipo: Tipo; que: string; quien: string | null };

function etiqueta(t: Traductor, tipo: Tipo): { tono: Tono; texto: string } {
  switch (tipo) {
    case "enviada": return { tono: "ok", texto: t("Enviada aos grupos") };
    case "aprobada": return { tono: "ok", texto: t("Aprovada") };
    case "reanudada": return { tono: "ok", texto: t("Retomada") };
    case "frenada": return { tono: "espera", texto: t("Parada") };
    case "no_salio": return { tono: "neutro", texto: t("Não foi publicada") };
    case "rechazada": return { tono: "neutro", texto: t("Rejeitada") };
    case "vista_previa": return { tono: "neutro", texto: t("Pré-visualização") };
    case "regla": return { tono: "neutro", texto: t("Regra") };
    case "campana": return { tono: "neutro", texto: t("Campanha") };
    case "grupo": return { tono: "neutro", texto: t("Grupo") };
    default: return { tono: "neutro", texto: t("Configuração") };
  }
}

const GRUPOS_DE_TIPO: Record<string, Tipo[]> = {
  envios: ["enviada", "no_salio", "vista_previa", "aprobada", "rechazada"],
  marcas: ["frenada", "reanudada", "regla"],
  cambios: ["campana", "grupo", "configuracion"],
};

export function PantallaHistorial() {
  const t = useT();
  const [eventos, setEventos] = useState<Evento[] | null>(null);
  const [marcas, setMarcas] = useState<Marca[]>([]);
  const [dias, setDias] = useState(7);
  const [marca, setMarca] = useState("");
  const [que, setQue] = useState("");
  const [erro, setErro] = useState(false);

  useEffect(() => {
    setEventos(null);
    Promise.all([api<Evento[]>(`/api/v1/publicaciones/historial?dias=${dias}`), api<Marca[]>("/api/v1/publicaciones/fuentes")])
      .then(([e, m]) => {
        setEventos(e);
        setMarcas(m);
      })
      .catch(() => setErro(true));
  }, [dias]);

  if (erro) return <p className="text-sm text-destructive">{t("Não foi possível carregar o histórico.")}</p>;

  const visibles = (eventos ?? []).filter((e) => (!marca || e.marcaId === marca) && (!que || GRUPOS_DE_TIPO[que]!.includes(e.tipo)));

  return (
    <div className="space-y-4">
      <Encabezado titulo={t("Histórico")} bajada={t("Uma linha por coisa que aconteceu: quem e quando. Serve para responder «por que não saiu?».")} />
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <label className="flex items-center gap-2">
          {t("Marca")}:
          <select className={selector} value={marca} onChange={(e) => setMarca(e.target.value)}>
            <option value="">{t("Todas")}</option>
            {marcas.map((m) => (<option key={m.id} value={m.id}>{m.name}</option>))}
          </select>
        </label>
        <label className="flex items-center gap-2">
          {t("O quê")}:
          <select className={selector} value={que} onChange={(e) => setQue(e.target.value)}>
            <option value="">{t("Tudo")}</option>
            <option value="envios">{t("Envios e aprovações")}</option>
            <option value="marcas">{t("Marcas paradas e retomadas")}</option>
            <option value="cambios">{t("Mudanças em campanhas, grupos e configuração")}</option>
          </select>
        </label>
        <select className={selector} value={dias} aria-label={t("Período")} onChange={(e) => setDias(Number(e.target.value))}>
          <option value={1}>{t("Hoje e ontem")}</option>
          <option value={7}>{t("Últimos 7 dias")}</option>
          <option value={30}>{t("Últimos 30 dias")}</option>
        </select>
      </div>
      {!eventos ? (
        <p className="text-sm text-muted-foreground">{t("Carregando…")}</p>
      ) : visibles.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("Nada neste período.")}</p>
      ) : (
        <Card className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-muted-foreground">
              <tr className="border-b">
                <th className="p-3 font-medium">{t("Quando")}</th>
                <th className="p-3 font-medium">{t("Marca")}</th>
                <th className="p-3 font-medium">{t("O que aconteceu")}</th>
                <th className="p-3 font-medium">{t("Quem")}</th>
              </tr>
            </thead>
            <tbody>
              {visibles.map((e, i) => {
                const et = etiqueta(t, e.tipo);
                return (
                  <tr key={i} className="border-b align-top last:border-0">
                    <td className="whitespace-nowrap p-3 tabular-nums">{diaYHora(t, e.cuando)}</td>
                    <td className="p-3">{marcas.find((m) => m.id === e.marcaId)?.name ?? "-"}</td>
                    <td className="p-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <Etiqueta tono={et.tono}>{et.texto}</Etiqueta>
                        <span>{e.que}</span>
                      </div>
                    </td>
                    <td className="p-3">{e.quien ?? t("Sistema")}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Card>
      )}
    </div>
  );
}
