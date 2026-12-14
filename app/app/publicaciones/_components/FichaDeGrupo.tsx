"use client";

/**
 * LA FICHA DE UN GRUPO: sus datos (nombre, máximo por día, hora límite), las campañas que lo
 * incluyen (solo lectura: para sacarlo de una campaña se edita la campaña) y su estado, que se
 * cambia con «Pausar grupo» o «Reanudar grupo».
 */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useT } from "@/hooks/i18n/useT";

import { api, Confirmar, Etiqueta, hhmm, nombreDelDiaLargo, type Destino } from "./comun";

export function FichaDeGrupo({ id }: { id: string }) {
  const t = useT();
  const router = useRouter();
  const [d, setD] = useState<Destino | null>(null);
  const [nombre, setNombre] = useState("");
  const [maximo, setMaximo] = useState("");
  const [hasta, setHasta] = useState("");
  const [confirmar, setConfirmar] = useState<"pausa" | "quitar" | null>(null);
  const [erro, setErro] = useState(false);

  const cargar = useCallback(async () => {
    try {
      const x = (await api<Destino[]>("/api/v1/publicaciones/destinos")).find((y) => y.id === id);
      if (!x) return setErro(true);
      setD(x);
      setNombre(x.name);
      setMaximo(String(x.daily_cap));
      setHasta(x.send_until ? hhmm(x.send_until) : "");
    } catch {
      setErro(true);
    }
  }, [id]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  if (erro) return <p className="text-sm text-destructive">{t("Não foi possível carregar o grupo.")}</p>;
  if (!d) return <p className="text-sm text-muted-foreground">{t("Carregando…")}</p>;

  // Envíos por día que le llegan, sumando las campañas activas (el máximo cuenta todo).
  const porDia = [1, 2, 3, 4, 5, 6, 7].map((dia) => d.campaigns.filter((c) => !c.paused).reduce((n, c) => n + c.slots.filter((s) => s.weekday === dia).length, 0));
  const pico = Math.max(...porDia);
  const diasPico = porDia.map((n, i) => (n === pico ? i + 1 : 0)).filter(Boolean);

  async function guardar() {
    const cambio: Record<string, unknown> = {};
    if (nombre.trim() && nombre.trim() !== d!.name) cambio.name = nombre.trim();
    if (Number(maximo) !== d!.daily_cap) cambio.daily_cap = Number(maximo);
    const h = hasta ? hasta.slice(0, 5) : null;
    if (h !== (d!.send_until ? hhmm(d!.send_until) : null)) cambio.send_until = h;
    if (Object.keys(cambio).length === 0) return router.push("/app/publicaciones/grupos");
    try {
      await api(`/api/v1/publicaciones/destinos/${d!.id}`, { method: "PATCH", body: JSON.stringify(cambio) });
      toast.success(`${nombre.trim() || d!.name}: ${t("salvo")}.`);
      router.push("/app/publicaciones/grupos");
    } catch {
      toast.error(t("Não foi possível salvar. O máximo por dia vai de 1 a 20."));
    }
  }

  async function pausa() {
    try {
      await api(`/api/v1/publicaciones/destinos/${d!.id}`, { method: "PATCH", body: JSON.stringify({ paused: !d!.paused }) });
      toast.success(d!.paused ? `${d!.name} ${t("retomado")}.` : `${d!.name} ${t("pausado")}.`);
      setConfirmar(null);
      await cargar();
    } catch {
      toast.error(t("Não foi possível salvar."));
    }
  }

  async function quitar() {
    try {
      await api(`/api/v1/publicaciones/destinos/${d!.id}`, { method: "DELETE" });
      toast.success(`${d!.name} ${t("tirado de Publicações")}.`);
      router.push("/app/publicaciones/grupos");
    } catch {
      toast.error(t("Não foi possível salvar."));
    }
  }

  return (
    <div className="space-y-5">
      <div className="text-sm text-muted-foreground">
        <Link className="hover:underline" href="/app/publicaciones/grupos">{t("Grupos")}</Link> / {d.name}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <h2 className="text-xl font-semibold">{d.name}</h2>
          <Etiqueta tono={d.paused ? "espera" : "ok"}>{d.paused ? t("Pausado") : t("Ativo")}</Etiqueta>
        </div>
        <Button variant={d.paused ? "default" : "outline"} onClick={() => setConfirmar("pausa")}>{d.paused ? t("Retomar grupo") : t("Pausar grupo")}</Button>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="space-y-3 p-5">
          <div className="font-medium">{t("Dados do grupo")}</div>
          <div className="grid grid-cols-[12rem_1fr] items-center gap-3 text-sm">
            <span className="text-muted-foreground">{t("Grupo do WhatsApp")}</span>
            <span>{d.group?.subject ?? "-"}</span>
            <Label htmlFor="g-nombre" className="font-normal text-muted-foreground">{t("Nome em Publicações")}</Label>
            <Input id="g-nombre" value={nombre} onChange={(e) => setNombre(e.target.value)} />
            <Label htmlFor="g-max" className="font-normal text-muted-foreground">{t("Máximo por dia")}</Label>
            <Input id="g-max" className="w-20" inputMode="numeric" value={maximo} onChange={(e) => setMaximo(e.target.value.replace(/\D/g, ""))} />
            <Label htmlFor="g-hasta" className="font-normal text-muted-foreground">{t("Nada depois das")}</Label>
            <div className="flex items-center gap-2">
              <Input id="g-hasta" type="time" className="w-32" value={hasta} onChange={(e) => setHasta(e.target.value)} />
              {hasta && <Button size="sm" variant="ghost" onClick={() => setHasta("")}>{t("Sem limite")}</Button>}
            </div>
          </div>
        </Card>
        <Card className="space-y-3 p-5">
          <div className="font-medium">{t("Campanhas que o incluem (só leitura)")}</div>
          {d.campaigns.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("Nenhuma campanha ainda.")}</p>
          ) : (
            <ul className="space-y-1 text-sm">
              {d.campaigns.map((c) => (
                <li key={c.id} className="flex items-center gap-2">
                  <Link className="hover:underline" href={`/app/publicaciones/campanas/${c.id}`}>{c.name}</Link>
                  {c.paused && <Etiqueta tono="espera">{t("Pausada")}</Etiqueta>}
                </li>
              ))}
            </ul>
          )}
          <p className="text-sm text-muted-foreground">
            {t("Para tirá-lo de uma campanha, edite a campanha.")}{" "}
            {pico > 0 && `${t("Recebe até")} ${pico} ${pico === 1 ? t("envio por dia") : t("envios por dia")} (${diasPico.map((x) => nombreDelDiaLargo(t, x).toLowerCase()).join(", ")})${pico > d.daily_cap ? `, ${t("mais que o máximo: o que passar não sai.")}` : pico === d.daily_cap ? `, ${t("justo o máximo.")}` : "."}`}
          </p>
        </Card>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button variant="ghost" className="text-destructive" onClick={() => setConfirmar("quitar")}>{t("Tirar de Publicações")}</Button>
        <div className="flex gap-2">
          <Button asChild variant="outline">
            <Link href="/app/publicaciones/grupos">{t("Cancelar")}</Link>
          </Button>
          <Button onClick={() => void guardar()}>{t("Salvar")}</Button>
        </div>
      </div>

      {confirmar === "pausa" && (
        <Confirmar abierto titulo={d.paused ? `${t("Retomar")} ${d.name}` : `${t("Pausar")} ${d.name}`} accion={d.paused ? t("Retomar grupo") : t("Pausar grupo")} peligro={!d.paused} onCerrar={() => setConfirmar(null)} onConfirmar={pausa}>
          <p>{d.paused ? t("Volta a receber as campanhas que o incluem, a partir do próximo horário.") : t("Não recebe nada de nenhuma campanha até ser retomado. As campanhas seguem para os outros grupos.")}</p>
          <p className="text-muted-foreground">{t("A etiqueta muda e fica registrado no Histórico com o seu nome.")}</p>
        </Confirmar>
      )}
      {confirmar === "quitar" && (
        <Confirmar abierto titulo={`${t("Tirar")} ${d.name} ${t("de Publicações")}`} accion={t("Tirar de Publicações")} peligro onCerrar={() => setConfirmar(null)} onConfirmar={quitar}>
          <p>{t("Sai de todas as campanhas e não recebe mais nada. O grupo continua ligado em Conexões e o que já foi publicado fica no Histórico.")}</p>
        </Confirmar>
      )}
    </div>
  );
}
