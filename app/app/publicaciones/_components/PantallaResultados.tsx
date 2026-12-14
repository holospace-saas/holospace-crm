"use client";

/**
 * RESULTADOS: ¿salieron todos o faltó alguno? Arriba la respuesta en una frase; abajo cada envío,
 * y al abrirlo, cada grupo con sus intentos, la hora y el motivo.
 */
import { Fragment, useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useT } from "@/hooks/i18n/useT";
import type { EstadoDeResultado, Resultados } from "@/lib/publicaciones/resultados";

import { api, Encabezado, Etiqueta, FUSO, horaLocal, motivoEnPalabras, selector, type Tono, type Traductor } from "./comun";

const hoyLocal = () => new Intl.DateTimeFormat("en-CA", { timeZone: FUSO }).format(new Date());

function etiqueta(t: Traductor, e: EstadoDeResultado): { tono: Tono; texto: string } {
  switch (e) {
    case "salio": return { tono: "ok", texto: t("Saiu") };
    case "no_salio": return { tono: "error", texto: t("Não chegou a sair") };
    case "sin_confirmar": return { tono: "espera", texto: t("Sem confirmação") };
    case "reintentando": return { tono: "espera", texto: t("Tentando de novo") };
    case "en_pausa": return { tono: "neutro", texto: t("Não era para sair") };
    default: return { tono: "neutro", texto: t("Ainda não saiu") };
  }
}

function respuesta(t: Traductor, r: Resultados["totales"]): { tono: Tono; texto: string } {
  const faltan = r.pendiente + r.reintentando;
  if (r.esperados === 0) return { tono: "neutro", texto: t("Neste dia não havia envios.") };
  const partes: string[] = [];
  if (r.no_salio > 0) partes.push(`${r.no_salio === 1 ? t("Não chegou a sair") : t("Não saíram")} ${r.no_salio} ${t("de")} ${r.esperados}`);
  if (r.sin_confirmar > 0) partes.push(`${r.sin_confirmar} ${t("sem confirmação: olhe o grupo")}`);
  if (partes.length === 0 && faltan === 0) return { tono: "ok", texto: `${t("Saíram todos")}: ${r.salio} ${t("de")} ${r.esperados}` };
  if (partes.length === 0) return { tono: "neutro", texto: `${t("Já saíram")} ${r.salio} ${t("de")} ${r.esperados}` };
  return { tono: r.no_salio > 0 ? "error" : "espera", texto: partes.join(" · ") };
}

const COLOR: Record<Tono, string> = { ok: "border-l-success", error: "border-l-destructive", espera: "border-l-warning", neutro: "border-l-border" };

export function PantallaResultados() {
  const t = useT();
  const [dia, setDia] = useState(hoyLocal);
  const [datos, setDatos] = useState<Resultados | null>(null);
  const [soloFallas, setSoloFallas] = useState(false);
  const [abierto, setAbierto] = useState<string | null>(null);
  const [erro, setErro] = useState(false);

  useEffect(() => {
    let vigente = true;
    const cargar = () =>
      api<Resultados>(`/api/v1/publicaciones/resultados?dia=${dia}`)
        .then((d) => { if (vigente) { setDatos(d); setErro(false); } })
        .catch(() => { if (vigente) setErro(true); });
    void cargar();
    const reloj = setInterval(cargar, 60_000);
    return () => { vigente = false; clearInterval(reloj); };
  }, [dia]);

  const r = datos ? respuesta(t, datos.totales) : null;
  const visibles = (datos?.envios ?? []).filter((e) => !soloFallas || e.estado === "no_salio" || e.estado === "sin_confirmar");

  return (
    <div className="space-y-4">
      <Encabezado titulo={t("Resultados dos envios")} bajada={t("Saíram todos ou faltou algum? Cada envio com o resultado, as tentativas e o motivo.")} />
      <div className="flex flex-wrap items-center gap-4 text-sm">
        <label className="flex items-center gap-2">
          {t("Dia")}:
          <input type="date" className={selector} value={dia} max={hoyLocal()} onChange={(e) => { if (e.target.value) { setDatos(null); setAbierto(null); setDia(e.target.value); } }} />
        </label>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={soloFallas} onChange={(e) => setSoloFallas(e.target.checked)} />
          {t("Só o que não saiu")}
        </label>
      </div>
      {erro && <p className="text-sm text-destructive">{t("Não foi possível carregar os resultados.")}</p>}
      {!datos || !r ? (
        !erro && <p className="text-sm text-muted-foreground">{t("Carregando…")}</p>
      ) : (
        <>
          <Card className={`border-l-4 p-4 ${COLOR[r.tono]}`}>
            <p className="text-xl font-semibold">{r.texto}</p>
            <p className="text-sm text-muted-foreground">
              {t("Saíram")}: {datos.totales.salio} · {t("Não saíram")}: {datos.totales.no_salio} · {t("Sem confirmação")}: {datos.totales.sin_confirmar} · {t("Faltam sair")}: {datos.totales.pendiente + datos.totales.reintentando}
              {datos.totales.en_pausa > 0 ? ` · ${t("Não era para sair")}: ${datos.totales.en_pausa}` : ""}
            </p>
          </Card>
          {visibles.length > 0 && (
            <Card className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="text-left text-muted-foreground">
                  <tr className="border-b">
                    <th className="p-3 font-medium">{t("Hora")}</th>
                    <th className="p-3 font-medium">{t("Campanha")}</th>
                    <th className="p-3 font-medium">{t("Resultado do envio")}</th>
                    <th className="p-3 font-medium">{t("Grupos")}</th>
                    <th className="p-3 font-medium">{t("Motivo")}</th>
                    <th className="p-3" />
                  </tr>
                </thead>
                <tbody>
                  {visibles.map((e) => {
                    const et = etiqueta(t, e.estado);
                    return (
                      <Fragment key={e.clave}>
                        <tr className="border-b align-top">
                          <td className="p-3 tabular-nums">{horaLocal(e.salida)}</td>
                          <td className="p-3">{e.campana ?? t("Campanha que já não existe (foi substituída ou eliminada)")}</td>
                          <td className="p-3"><Etiqueta tono={et.tono}>{et.texto}</Etiqueta></td>
                          <td className="p-3 tabular-nums">{e.grupos.filter((g) => g.estado === "salio").length} {t("de")} {e.total}</td>
                          <td className="p-3">{["no_salio", "sin_confirmar", "en_pausa"].includes(e.estado) && e.motivo ? motivoEnPalabras(t, e.motivo) : "-"}</td>
                          <td className="p-3 text-right">
                            {e.grupos.length > 0 && <Button size="sm" variant="ghost" onClick={() => setAbierto(abierto === e.clave ? null : e.clave)}>{abierto === e.clave ? t("Ocultar detalhe") : t("Ver detalhe")}</Button>}
                          </td>
                        </tr>
                        {abierto === e.clave && e.grupos.map((g, i) => {
                          const eg = etiqueta(t, g.estado);
                          return (
                            <tr key={`${e.clave}-${i}`} className="border-b bg-muted/40 align-top">
                              <td />
                              <td className="p-3 font-medium">{g.grupo}</td>
                              <td className="p-3"><Etiqueta tono={eg.tono}>{eg.texto}</Etiqueta></td>
                              <td className="p-3" colSpan={3}>
                                <p>{g.aprobada ? `${t("Aprovada às")} ${horaLocal(g.aprobada)}` : t("Sem aprovação")}</p>
                                {g.intentos.length === 0 && <p>{t("Não chegou a ser tentado.")}</p>}
                                {g.intentos.map((x, n) => (
                                  <p key={n}>
                                    {t("Tentativa")} {n + 1} {t("de")} 3, {horaLocal(x.cuando)}: {x.resultado === "salio" ? t("o WhatsApp aceitou") : x.resultado === "fallo" ? t("o WhatsApp deu erro") : t("o WhatsApp não respondeu")}{x.detalle ? ` (${x.detalle})` : ""}
                                  </p>
                                ))}
                                {["no_salio", "sin_confirmar"].includes(g.estado) && g.motivo && <p>{motivoEnPalabras(t, g.motivo)}</p>}
                              </td>
                            </tr>
                          );
                        })}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </Card>
          )}
          <p className="text-xs text-muted-foreground">{t("«Saiu» quer dizer que o WhatsApp aceitou a mensagem. Em grupos, o WhatsApp não avisa se cada pessoa a recebeu.")}</p>
        </>
      )}
    </div>
  );
}
