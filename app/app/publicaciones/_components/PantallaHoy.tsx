"use client";

/**
 * HOY: lo que sale hoy y lo que espera tu OK. Arriba, las marcas frenadas (con el camino a Marcas);
 * después, lo que espera aprobación; abajo, el día entero hora por hora con su estado.
 */
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useT } from "@/hooks/i18n/useT";

import { api, Confirmar, diaYHora, Etiqueta, etiquetaDelEnvio, horaLocal, motivoEnPalabras, Pieza, type Envio, type Hoy, type Marca, type Traductor } from "./comun";

const VISTA_PREVIA_MIN = 45;
const VENCE_MIN = 30;
const masMinutos = (iso: string, min: number) => new Date(Date.parse(iso) + min * 60_000).toISOString();

function detalle(t: Traductor, e: Envio, marcas: Marca[]): string {
  switch (e.estado) {
    case "enviada":
      return `${e.enviadas} ${t("de")} ${e.corridas.length} ${e.corridas.length === 1 ? t("grupo") : t("grupos")}${e.primerEnvio && e.ultimoEnvio ? `, ${horaLocal(e.primerEnvio)}${e.primerEnvio === e.ultimoEnvio ? "" : ` ${t("a")} ${horaLocal(e.ultimoEnvio)}`}` : ""}`;
    case "espera_ok":
      return `${t("vence às")} ${horaLocal(masMinutos(e.salida, VENCE_MIN))} ${t("se ninguém aprovar")}`;
    case "frenada": {
      const m = marcas.find((x) => x.id === e.marcaId);
      return `${t("sai se você retomar")} ${m?.name ?? ""} ${t("antes das")} ${e.hora}`;
    }
    case "programada":
      return `${t("a pré-visualização chega às")} ${horaLocal(masMinutos(e.salida, -VISTA_PREVIA_MIN))}`;
    case "pausada":
      return t("a campanha está pausada");
    case "aprobada":
      return `${t("sai às")} ${e.hora}`;
    case "sin_grupos":
      return t("todos os grupos desta campanha estão pausados");
    case "no_salio":
    case "rechazada":
      return motivoEnPalabras(t, e.motivo);
    default:
      return "";
  }
}

export function PantallaHoy() {
  const t = useT();
  const [hoy, setHoy] = useState<Hoy | null>(null);
  const [marcas, setMarcas] = useState<Marca[]>([]);
  const [erro, setErro] = useState(false);
  const [ver, setVer] = useState<string | null>(null);
  const [confirmar, setConfirmar] = useState<{ envio: Envio; decision: "aprobar" | "rechazar" } | null>(null);

  const cargar = useCallback(async () => {
    try {
      const [h, m] = await Promise.all([api<Hoy>("/api/v1/publicaciones/hoy"), api<Marca[]>("/api/v1/publicaciones/fuentes")]);
      setHoy(h);
      setMarcas(m);
      setErro(false);
    } catch {
      setErro(true);
    }
  }, []);

  useEffect(() => {
    void cargar();
    // Hoy cambia solo (vistas previas, aprobaciones por WhatsApp, envíos): se refresca cada minuto.
    const id = setInterval(() => void cargar(), 60_000);
    return () => clearInterval(id);
  }, [cargar]);

  async function resolver(e: Envio, decision: "aprobar" | "rechazar") {
    let fallo = false;
    for (const id of e.pendientes) {
      try {
        await api(`/api/v1/publicaciones/corridas/${id}`, { method: "POST", body: JSON.stringify({ decision }) });
      } catch {
        fallo = true;
      }
    }
    setConfirmar(null);
    if (fallo) toast.error(t("Alguma publicação já não estava esperando aprovação."));
    else toast.success(decision === "aprobar" ? `${t("Aprovada")}: ${e.campana} ${t("sai às")} ${e.hora}.` : `${t("Rejeitada")}: ${e.campana} ${t("não sai hoje às")} ${e.hora}.`);
    await cargar();
  }

  if (erro) return <p className="text-sm text-destructive">{t("Não foi possível carregar as publicações.")}</p>;
  if (!hoy) return <p className="text-sm text-muted-foreground">{t("Carregando…")}</p>;

  const frenadas = marcas.filter((m) => m.en_pausa);
  const esperan = hoy.envios.filter((e) => e.estado === "espera_ok");

  return (
    <div className="space-y-5">
      <div>
        <h2 className="text-lg font-semibold">{t("Hoje")}, {diaYHora(t, hoy.ahora).split(" ").slice(0, 2).join(" ")}</h2>
        <p className="text-sm text-muted-foreground">{t("O que sai hoje e o que espera seu OK. Para parar ou retomar uma marca: Marcas.")}</p>
      </div>

      {frenadas.map((m) => (
        <Card key={m.id} className="flex flex-wrap items-center justify-between gap-3 border-warning-fg/30 bg-warning-bg/40 p-4">
          <div className="text-sm">
            <b>{m.name}</b> {t("está parada")}
            {m.estado_desde ? ` ${t("desde")} ${diaYHora(t, m.estado_desde)}` : ""}
            {m.estado_por === "regla_de_los_lunes" ? ` (${t("regra das segundas, esperando as listas")})` : m.estado_quien ? ` (${t("parada por")} ${m.estado_quien})` : ""}. {t("Nada desta marca sai até você retomá-la.")}
          </div>
          <Button asChild variant="outline" size="sm">
            <Link href="/app/publicaciones/marcas">{t("Ir para Marcas")}</Link>
          </Button>
        </Card>
      ))}

      {esperan.length > 0 && (
        <section className="space-y-2">
          <h3 className="font-medium">{t("Espera seu OK")} ({esperan.length})</h3>
          {esperan.map((e) => {
            const vista = hoy.vistas[e.slotId];
            return (
              <Card key={e.slotId} className="space-y-3 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-sm">
                    <b>{e.hora} · {e.campana}</b> · {e.corridas.length} {e.corridas.length === 1 ? t("grupo") : t("grupos")} · {t("vence às")} {horaLocal(masMinutos(e.salida, VENCE_MIN))}
                  </div>
                  <div className="flex gap-2">
                    {vista && <Button size="sm" variant="ghost" onClick={() => setVer(ver === e.slotId ? null : e.slotId)}>{ver === e.slotId ? t("Ocultar pré-visualização") : t("Ver pré-visualização")}</Button>}
                    <Button size="sm" variant="outline" onClick={() => setConfirmar({ envio: e, decision: "rechazar" })}>{t("Rejeitar")}</Button>
                    <Button size="sm" onClick={() => setConfirmar({ envio: e, decision: "aprobar" })}>{t("Aprovar")}</Button>
                  </div>
                </div>
                {ver === e.slotId && vista && (
                  <div className="space-y-2">
                    <Pieza url={vista.pieza_url} mime={vista.pieza_mime} />
                    {vista.texto && <pre className="max-h-96 overflow-auto whitespace-pre-wrap rounded-md bg-muted p-3 text-sm">{vista.texto}</pre>}
                  </div>
                )}
              </Card>
            );
          })}
        </section>
      )}

      <section className="space-y-2">
        <h3 className="font-medium">{t("O dia")}</h3>
        {hoy.envios.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("Hoje nenhuma campanha tem horário.")}</p>
        ) : (
          <Card className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-muted-foreground">
                <tr className="border-b">
                  <th className="p-3 font-medium">{t("Hora")}</th>
                  <th className="p-3 font-medium">{t("Campanha")}</th>
                  <th className="p-3 font-medium">{t("Grupos")}</th>
                  <th className="p-3 font-medium">{t("Estado")}</th>
                </tr>
              </thead>
              <tbody>
                {hoy.envios.map((e) => {
                  const et = etiquetaDelEnvio(t, e.estado);
                  return (
                    <tr key={e.slotId} className="border-b last:border-0">
                      <td className="p-3 tabular-nums">{e.hora}</td>
                      <td className="p-3">
                        {e.campanaId ? (
                          <Link className="hover:underline" href={`/app/publicaciones/campanas/${e.campanaId}`}>{e.campana}</Link>
                        ) : (
                          <span className="text-muted-foreground">{t("Campanha que já não existe (foi substituída ou eliminada)")}</span>
                        )}
                      </td>
                      <td className="p-3">
                        {e.grupos}
                        {e.gruposPausados > 0 && <span className="text-muted-foreground"> ({e.gruposPausados} {t("pausados")})</span>}
                      </td>
                      <td className="p-3">
                        <div className="flex flex-wrap items-center gap-2">
                          <Etiqueta tono={et.tono}>{et.texto}</Etiqueta>
                          <span className="text-muted-foreground">{detalle(t, e, marcas)}</span>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </Card>
        )}
      </section>

      {confirmar && (
        <Confirmar
          abierto
          titulo={confirmar.decision === "aprobar" ? `${t("Aprovar")} ${confirmar.envio.campana}` : `${t("Rejeitar")} ${confirmar.envio.campana}`}
          accion={confirmar.decision === "aprobar" ? t("Aprovar") : t("Rejeitar")}
          peligro={confirmar.decision === "rechazar"}
          onCerrar={() => setConfirmar(null)}
          onConfirmar={() => resolver(confirmar.envio, confirmar.decision)}
        >
          {confirmar.decision === "aprobar" ? (
            <p>{t("Sai hoje às")} {confirmar.envio.hora} {t("em")} {confirmar.envio.pendientes.length} {confirmar.envio.pendientes.length === 1 ? t("grupo") : t("grupos")}, {t("um depois do outro.")}</p>
          ) : (
            <p>{t("Não sai hoje às")} {confirmar.envio.hora} {t("em nenhum dos")} {confirmar.envio.pendientes.length} {confirmar.envio.pendientes.length === 1 ? t("grupo") : t("grupos")}. {t("O próximo horário da campanha segue igual.")}</p>
          )}
          <p className="text-muted-foreground">{t("Fica registrado no Histórico com o seu nome.")}</p>
        </Confirmar>
      )}
    </div>
  );
}
