"use client";

/**
 * LA FICHA DE UNA CAMPAÑA: qué se publica, cuándo (grilla de horas × días: un mismo día puede
 * tener varios horarios), dónde (grupos en orden, escalonados) y cómo se aprueba. Antes de
 * guardar dice lo que el motor va a hacer: a qué hora recibe el último grupo, si alguno queda
 * después de su hora límite y si algún día un grupo supera su máximo (sumando todas las campañas).
 */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useT } from "@/hooks/i18n/useT";
import { controlesDeCampana, horariosDeGrilla, resumenDeHorario, type Control } from "@/lib/publicaciones/plan";

import {
  api,
  Confirmar,
  Etiqueta,
  hhmm,
  nombreDelDia,
  nombreDelDiaLargo,
  Pieza,
  selector,
  type Campana,
  type Destino,
  type Formato,
  type GrupoLibre,
  type Hoy,
  type Marca,
  type Tipo,
  type Traductor,
} from "./comun";

type Fila = { hora: string; dias: Record<number, number | null> };
type Borrador = {
  name: string;
  source_id: string;
  content_type: Tipo;
  format: Formato;
  header_text: string;
  footer_text: string;
  approval_mode: "manual" | "auto";
  approval_group_id: string;
  stagger_minutes: number;
  paused: boolean;
  filas: Fila[];
  orden: string[];
  lista: string;
};
type VistaDeCampana = { disponible: true; texto: string; pieza: { nombre: string; mime: string; url: string } | null } | { disponible: false; motivo: string };

const DIAS = [1, 2, 3, 4, 5, 6, 7];

function aFilas(c: Campana): Fila[] {
  const m = new Map<string, Record<number, number | null>>();
  for (const s of c.slots) {
    const h = hhmm(s.local_time);
    m.set(h, { ...(m.get(h) ?? {}), [s.weekday]: s.product_index ?? null });
  }
  return [...m.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([hora, dias]) => ({ hora, dias }));
}

function deCampana(c: Campana, copia: boolean, t: Traductor): Borrador {
  const orden = [...c.targets].sort((a, b) => a.position - b.position);
  return {
    name: copia ? `${c.name} (${t("cópia")})` : c.name,
    source_id: c.source_id ?? "",
    content_type: c.content_type,
    format: c.format,
    header_text: c.header_text ?? "",
    footer_text: c.footer_text ?? "",
    approval_mode: c.approval_mode,
    approval_group_id: c.approval_group_id ?? "",
    stagger_minutes: c.stagger_minutes,
    paused: copia ? true : c.paused,
    filas: aFilas(c),
    orden: orden.map((x) => x.destination_id),
    lista: orden.find((x) => x.list_ref)?.list_ref ?? "",
  };
}

const VACIO: Borrador = {
  name: "",
  source_id: "",
  content_type: "price_list_general",
  format: "text",
  header_text: "",
  footer_text: "",
  approval_mode: "manual",
  approval_group_id: "",
  stagger_minutes: 3,
  paused: false,
  filas: [],
  orden: [],
  lista: "",
};

function textoDelControl(t: Traductor, c: Control): { tono: "ok" | "espera" | "neutro" | "error"; texto: string } {
  switch (c.tipo) {
    case "horario_ocupado": {
      // «Campaña» Mar, Jue, Sáb 19:30 — una vez por campaña y hora, no un renglón por día.
      const porCampanaYHora = new Map<string, { campana: string; hora: string; dias: number[] }>();
      for (const x of c.choques) {
        const k = `${x.campana}|${x.hora}`;
        const g = porCampanaYHora.get(k) ?? { campana: x.campana, hora: x.hora, dias: [] };
        g.dias.push(x.dia);
        porCampanaYHora.set(k, g);
      }
      const detalle = [...porCampanaYHora.values()].map((g) => `«${g.campana}» ${g.dias.map((d) => nombreDelDia(t, d)).join(", ")} ${g.hora}`).join("; ");
      return { tono: "error", texto: `${t("Não dá para salvar: esses grupos já recebem outra campanha nesse horário.")} ${detalle}. ${t("Tire o horário daqui ou da outra campanha.")}` };
    }
    case "ultimo_grupo":
      return { tono: "ok", texto: `${t("O último grupo recebe às")} ${c.hora}.` };
    case "despues_del_limite":
      return { tono: "espera", texto: `${c.grupo} ${t("receberia às")} ${c.hora}, ${t("depois do limite das")} ${c.limite}: ${t("nesse horário não recebe.")}` };
    case "supera_el_maximo":
      return {
        tono: "espera",
        texto: `${t("Passam do máximo por dia, somando todas as campanhas (o que passar não sai):")} ${c.grupos
          .map((g) => `${g.grupo} ${g.dias.map((d) => nombreDelDia(t, d)).join(", ")} (${g.envios} ${t("de")} ${g.maximo})`)
          .join("; ")}.`,
      };
    default:
      return c.grupos.length === 1
        ? { tono: "neutro", texto: `${c.grupos[0]} ${t("está pausado: não recebe até ser retomado em Grupos.")}` }
        : { tono: "neutro", texto: `${c.grupos.length} ${t("grupos pausados não recebem até serem retomados em Grupos:")} ${c.grupos.join(", ")}.` };
  }
}

export function FichaDeCampana({ id, duplicarDe }: { id: string | null; duplicarDe: string | null }) {
  const t = useT();
  const router = useRouter();
  const [campanas, setCampanas] = useState<Campana[]>([]);
  const [destinos, setDestinos] = useState<Destino[]>([]);
  const [marcas, setMarcas] = useState<Marca[]>([]);
  const [gruposAp, setGruposAp] = useState<GrupoLibre[]>([]);
  const [hoy, setHoy] = useState<Hoy | null>(null);
  const [listas, setListas] = useState<Array<{ ref: string; nombre: string }>>([]);
  const [listasFalla, setListasFalla] = useState(false);
  const [b, setB] = useState<Borrador | null>(null);
  const [nuevaHora, setNuevaHora] = useState("");
  const [vista, setVista] = useState<{ cargando: boolean; datos: VistaDeCampana | null } | null>(null);
  const [confirmar, setConfirmar] = useState<"pausar" | "eliminar" | null>(null);
  const [guardando, setGuardando] = useState(false);
  const [erro, setErro] = useState(false);

  const actual = campanas.find((c) => c.id === id) ?? null;

  const cargar = useCallback(async () => {
    try {
      const [c, d, m, g, h] = await Promise.all([
        api<Campana[]>("/api/v1/publicaciones/campanas"),
        api<Destino[]>("/api/v1/publicaciones/destinos"),
        api<Marca[]>("/api/v1/publicaciones/fuentes"),
        api<GrupoLibre[]>("/api/v1/publicaciones/grupos?para=aprobacion"),
        api<Hoy>("/api/v1/publicaciones/hoy"),
      ]);
      setCampanas(c);
      setDestinos(d);
      setMarcas(m);
      setGruposAp(g);
      setHoy(h);
      return c;
    } catch {
      setErro(true);
      return null;
    }
  }, []);

  useEffect(() => {
    void cargar().then((c) => {
      if (!c) return;
      const base = c.find((x) => x.id === (id ?? duplicarDe));
      if (id && !base) return setErro(true);
      setB(base ? deCampana(base, !id, t) : VACIO);
    });
    // `t` cambia de identidad con el idioma; el borrador se arma una sola vez.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cargar, id, duplicarDe]);

  const fuente = b?.source_id;
  useEffect(() => {
    setListas([]);
    setListasFalla(false);
    if (!fuente) return;
    api<{ listas: Array<{ ref: string; nombre: string }> }>(`/api/v1/publicaciones/fuentes/${fuente}/manifiesto`)
      .then((m) => setListas(m.listas))
      .catch(() => setListasFalla(true));
  }, [fuente]);

  const conProducto = b?.content_type === "product_n";
  const slots = useMemo(() => (b ? horariosDeGrilla(b.filas.map((f) => ({ hora: f.hora, dias: new Map(Object.entries(f.dias).map(([k, v]) => [Number(k), v])) })), conProducto) : []), [b, conProducto]);
  const controles = useMemo(() => {
    if (!b) return [];
    const planDestinos = destinos.map((d) => ({ id: d.id, name: d.name, paused: d.paused, daily_cap: d.daily_cap, send_until: d.send_until }));
    return controlesDeCampana({ id, slots, stagger_minutes: b.stagger_minutes, targets: b.orden.map((x) => ({ destination_id: x })) }, planDestinos, campanas);
  }, [b, slots, destinos, campanas, id]);

  if (erro) return <p className="text-sm text-destructive">{t("Não foi possível carregar a campanha.")}</p>;
  if (!b) return <p className="text-sm text-muted-foreground">{t("Carregando…")}</p>;

  const set = (c: Partial<Borrador>) => setB((x) => (x ? { ...x, ...c } : x));
  const marca = marcas.find((m) => m.id === b.source_id);

  function alternar(hora: string, dia: number) {
    set({
      filas: b!.filas.map((f) => {
        if (f.hora !== hora) return f;
        const dias = { ...f.dias };
        if (dia in dias) delete dias[dia];
        else dias[dia] = conProducto ? 1 : null;
        return { ...f, dias };
      }),
    });
  }

  function agregarHora() {
    const h = nuevaHora.slice(0, 5);
    if (!/^\d{2}:\d{2}$/.test(h)) return;
    if (b!.filas.some((f) => f.hora === h)) return toast.error(t("Esse horário já está na grade."));
    set({ filas: [...b!.filas, { hora: h, dias: {} }].sort((x, y) => x.hora.localeCompare(y.hora)) });
    setNuevaHora("");
  }

  function mover(i: number, delta: number) {
    const o = [...b!.orden];
    const j = i + delta;
    if (j < 0 || j >= o.length) return;
    [o[i], o[j]] = [o[j]!, o[i]!];
    set({ orden: o });
  }

  async function guardar() {
    if (!b) return;
    if (!b.name.trim()) return toast.error(t("Falta o nome da campanha."));
    if (slots.length === 0) return toast.error(t("Marque pelo menos um dia num horário."));
    if (b.orden.length === 0) return toast.error(t("Escolha pelo menos um grupo."));
    if (b.content_type === "price_list_general" && !b.lista) return toast.error(t("Escolha a lista do site."));
    const cuerpo = {
      name: b.name.trim(),
      source_id: b.source_id || null,
      content_type: b.content_type,
      format: b.content_type === "price_list_general" ? "text" : b.format,
      header_text: b.header_text,
      footer_text: b.footer_text,
      approval_mode: b.approval_mode,
      approval_group_id: b.approval_mode === "manual" && b.approval_group_id ? b.approval_group_id : null,
      stagger_minutes: b.stagger_minutes,
      paused: b.paused,
      slots,
      targets: b.orden.map((destination_id) => ({ destination_id, list_ref: b.content_type === "price_list_general" ? b.lista : null })),
    };
    setGuardando(true);
    try {
      await api(id ? `/api/v1/publicaciones/campanas/${id}` : "/api/v1/publicaciones/campanas", { method: id ? "PUT" : "POST", body: JSON.stringify(cuerpo) });
      toast.success(`${t("Campanha salva")}: ${b.name.trim()}.`);
      router.push("/app/publicaciones/campanas");
    } catch (e) {
      const codigo = e instanceof Error ? e.message : "";
      toast.error(
        codigo === "horario_ocupado"
          ? t("Um horário choca com outra campanha nos mesmos grupos: veja o aviso em Quando.")
          : codigo === "campana_ja_existe"
            ? t("Já existe uma campanha com esse nome.")
            : t("A campanha tem algum erro. Revise nome, horários, grupos e listas."),
      );
    } finally {
      setGuardando(false);
    }
  }

  async function pausar() {
    if (!actual) return;
    try {
      await api(`/api/v1/publicaciones/campanas/${actual.id}`, { method: "PATCH", body: JSON.stringify({ paused: !actual.paused }) });
      toast.success(actual.paused ? `${actual.name} ${t("retomada")}.` : `${actual.name} ${t("pausada")}.`);
      setConfirmar(null);
      const c = await cargar();
      const nueva = c?.find((x) => x.id === actual.id);
      if (nueva) set({ paused: nueva.paused });
    } catch {
      toast.error(t("Não foi possível salvar."));
    }
  }

  async function eliminar() {
    if (!actual) return;
    try {
      await api(`/api/v1/publicaciones/campanas/${actual.id}`, { method: "DELETE" });
      toast.success(`${actual.name} ${t("eliminada")}.`);
      router.push("/app/publicaciones/campanas");
    } catch {
      toast.error(t("Não foi possível salvar."));
    }
  }

  async function verVistaPrevia() {
    if (!actual) return;
    if (vista) return setVista(null);
    setVista({ cargando: true, datos: null });
    try {
      setVista({ cargando: false, datos: await api<VistaDeCampana>(`/api/v1/publicaciones/campanas/${actual.id}/vista-previa`) });
    } catch {
      setVista({ cargando: false, datos: { disponible: false, motivo: "sitio_no_responde" } });
    }
  }

  const hoyDeEsta = hoy?.envios.filter((e) => e.campanaId === id && Date.parse(e.salida) > Date.parse(hoy.ahora) && !["enviada", "no_salio", "rechazada"].includes(e.estado)) ?? [];
  const destinosOrdenados = b.orden.map((x) => destinos.find((d) => d.id === x)).filter((d): d is Destino => !!d);
  const libres = destinos.filter((d) => !b.orden.includes(d.id));
  const gruposDeEnvio = new Set(destinosOrdenados.map((d) => d.group_id));

  return (
    <div className="space-y-5">
      <div className="text-sm text-muted-foreground">
        <Link className="hover:underline" href="/app/publicaciones/campanas">{t("Campanhas")}</Link> / {actual?.name ?? t("Nova campanha")}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <h2 className="text-xl font-semibold">{b.name || t("Nova campanha")}</h2>
          {actual && <Etiqueta tono={actual.paused ? "espera" : "ok"}>{actual.paused ? t("Pausada") : t("Ativa")}</Etiqueta>}
        </div>
        {actual && (
          <div className="flex flex-wrap gap-2">
            <Button variant="ghost" onClick={() => void verVistaPrevia()}>{vista ? t("Ocultar pré-visualização") : t("Ver pré-visualização")}</Button>
            <Button asChild variant="outline">
              <Link href={`/app/publicaciones/campanas/nueva?duplicar=${actual.id}`}>{t("Duplicar")}</Link>
            </Button>
            <Button variant="outline" onClick={() => setConfirmar("pausar")}>{actual.paused ? t("Retomar campanha") : t("Pausar campanha")}</Button>
          </div>
        )}
      </div>

      {vista && (
        <Card className="space-y-2 p-4">
          <div className="font-medium">{t("O que publicaria hoje")}</div>
          {vista.cargando && <p className="text-sm text-muted-foreground">{t("Trazendo do site…")}</p>}
          {vista.datos && !vista.datos.disponible && <p className="text-sm text-destructive">{t("O site não tem este conteúdo agora.")}</p>}
          {vista.datos?.disponible && (
            <>
              {vista.datos.pieza && <Pieza url={vista.datos.pieza.url} mime={vista.datos.pieza.mime} />}
              <pre className="max-h-96 overflow-auto whitespace-pre-wrap rounded-md bg-muted p-3 text-sm">{vista.datos.texto}</pre>
            </>
          )}
        </Card>
      )}

      <Card className="space-y-4 p-5">
        <div className="font-medium">{t("1. O quê")}</div>
        <div className="grid gap-3 md:grid-cols-2">
          <div className="space-y-1">
            <Label htmlFor="c-marca">{t("Marca")}</Label>
            <select
              id="c-marca"
              className={`${selector} w-full`}
              value={b.source_id}
              onChange={(e) => {
                const m = marcas.find((x) => x.id === e.target.value);
                set({ source_id: e.target.value, lista: "", name: !b.name && m ? `${m.name} · ` : b.name });
              }}
            >
              <option value="">{t("Escolher marca…")}</option>
              {marcas.map((m) => (<option key={m.id} value={m.id}>{m.name}</option>))}
            </select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="c-nombre">{t("Nome (Marca · Conteúdo)")}</Label>
            <Input id="c-nombre" value={b.name} placeholder={t("Ex.: Póke · Lista de importados")} onChange={(e) => set({ name: e.target.value })} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="c-tipo">{t("Conteúdo")}</Label>
            <select
              id="c-tipo"
              className={`${selector} w-full`}
              value={b.content_type}
              onChange={(e) => {
                const tipo = e.target.value as Tipo;
                const conProd = tipo === "product_n";
                set({ content_type: tipo, format: tipo === "price_list_general" ? "text" : b.format, filas: b.filas.map((f) => ({ ...f, dias: Object.fromEntries(Object.keys(f.dias).map((k) => [k, conProd ? (f.dias[Number(k)] ?? 1) : null])) })) });
              }}
            >
              <option value="price_list_general">{t("Lista de preços")}</option>
              <option value="picks_list">{t("Selecionados da semana")}</option>
              <option value="product_n">{t("Produto da semana")}</option>
            </select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="c-formato">{t("Formato")}</Label>
            <select id="c-formato" className={`${selector} w-full`} value={b.format} disabled={b.content_type === "price_list_general"} onChange={(e) => set({ format: e.target.value as Formato })}>
              <option value="text">{t("Texto")}</option>
              <option value="image">{t("Post (imagem)")}</option>
              <option value="reel">{t("Reel (vídeo)")}</option>
            </select>
          </div>
          {b.content_type === "price_list_general" && (
            <div className="space-y-1">
              <Label htmlFor="c-lista">{t("Lista do site")}</Label>
              <select id="c-lista" className={`${selector} w-full`} value={b.lista} onChange={(e) => set({ lista: e.target.value })}>
                <option value="">{t("Escolher lista…")}</option>
                {b.lista && !listas.some((l) => l.ref === b.lista) && <option value={b.lista}>{b.lista}</option>}
                {listas.map((l) => (<option key={l.ref} value={l.ref}>{l.nombre}</option>))}
              </select>
              {listasFalla && <p className="text-xs text-destructive">{t("Não foi possível ler as listas do site. Teste a conexão em Marcas.")}</p>}
            </div>
          )}
        </div>
        <div className="grid gap-3 md:grid-cols-2">
          <div className="space-y-1">
            <Label htmlFor="c-cab">{t("Mensagem de cabeçalho (opcional)")}</Label>
            <Input id="c-cab" value={b.header_text} onChange={(e) => set({ header_text: e.target.value })} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="c-pie">{t("Mensagem de rodapé (opcional)")}</Label>
            <Input id="c-pie" value={b.footer_text} onChange={(e) => set({ footer_text: e.target.value })} />
          </div>
        </div>
      </Card>

      <Card className="space-y-4 p-5">
        <div>
          <div className="font-medium">{t("2. Quando")}</div>
          <p className="text-sm text-muted-foreground">
            {t("Marque em que dias sai cada horário. Um mesmo dia pode ter vários horários.")}
            {conProducto ? ` ${t("Em cada dia marcado, escolha qual produto sai.")}` : ""}
          </p>
        </div>
        <div className="overflow-x-auto">
          <table className="text-sm">
            <thead>
              <tr className="text-muted-foreground">
                <th className="p-2 text-left font-medium">{t("Horário")}</th>
                {DIAS.map((d) => (<th key={d} className="w-16 p-2 font-medium">{nombreDelDia(t, d)}</th>))}
                <th />
              </tr>
            </thead>
            <tbody>
              {b.filas.map((f) => (
                <tr key={f.hora}>
                  <td className="p-2 font-medium tabular-nums">{f.hora}</td>
                  {DIAS.map((d) => {
                    const on = d in f.dias;
                    return (
                      <td key={d} className="p-1 text-center">
                        <div className={`flex h-10 w-14 items-center justify-center rounded-md border ${on ? "border-foreground bg-foreground text-background" : "bg-background"}`}>
                          <button type="button" className="h-full flex-1" aria-pressed={on} aria-label={`${nombreDelDiaLargo(t, d)} ${f.hora}`} onClick={() => alternar(f.hora, d)}>
                            {on && !conProducto ? "✓" : ""}
                          </button>
                          {on && conProducto && (
                            <select
                              aria-label={`${t("Produto")} ${nombreDelDiaLargo(t, d)} ${f.hora}`}
                              className="mr-1 h-7 rounded-md bg-background px-1 text-xs text-foreground"
                              value={f.dias[d] ?? 1}
                              onChange={(e) => set({ filas: b.filas.map((x) => (x.hora === f.hora ? { ...x, dias: { ...x.dias, [d]: Number(e.target.value) } } : x)) })}
                            >
                              {[1, 2, 3, 4, 5, 6].map((n) => (<option key={n} value={n}>{n}</option>))}
                            </select>
                          )}
                        </div>
                      </td>
                    );
                  })}
                  <td className="p-2">
                    <Button size="sm" variant="ghost" onClick={() => set({ filas: b.filas.filter((x) => x.hora !== f.hora) })}>{t("Tirar")}</Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Input type="time" className="w-32" value={nuevaHora} aria-label={t("Novo horário")} onChange={(e) => setNuevaHora(e.target.value)} />
          <Button size="sm" variant="outline" disabled={!nuevaHora} onClick={agregarHora}>{t("Adicionar outro horário")}</Button>
          <span className="text-xs text-muted-foreground">{t("Hora de Buenos Aires. A pré-visualização chega 45 minutos antes.")}</span>
        </div>
        {slots.length > 0 && (
          <p className="text-sm">
            <b>{slots.length} {slots.length === 1 ? t("envio por semana") : t("envios por semana")}</b> · {resumenDeHorario(slots, (n) => nombreDelDia(t, n), conProducto)}
          </p>
        )}
        {controles.length > 0 && (
          <div className="space-y-1">
            {controles.map((c, i) => {
              const x = textoDelControl(t, c);
              return (
                <div key={i} className="flex items-start gap-2 text-sm">
                  <Etiqueta tono={x.tono}>{x.tono === "ok" ? t("Bem") : x.tono === "espera" ? t("Atenção") : x.tono === "error" ? t("Choque") : t("Aviso")}</Etiqueta>
                  <span>{x.texto}</span>
                </div>
              );
            })}
          </div>
        )}
      </Card>

      <Card className="space-y-4 p-5">
        <div>
          <div className="font-medium">{t("3. Onde")}</div>
          <p className="text-sm text-muted-foreground">{t("Nesta ordem, um grupo depois do outro. Use as setas para mudar a ordem.")}</p>
        </div>
        <div className="flex items-center gap-2 text-sm">
          <Label htmlFor="c-esc">{t("Minutos entre um grupo e outro")}</Label>
          <Input id="c-esc" className="w-16" inputMode="numeric" value={String(b.stagger_minutes)} onChange={(e) => set({ stagger_minutes: Math.max(0, Math.min(60, Number(e.target.value) || 0)) })} />
        </div>
        {destinosOrdenados.length === 0 && <p className="text-sm text-muted-foreground">{t("Nenhum grupo ainda.")}</p>}
        <ol className="space-y-1">
          {destinosOrdenados.map((d, i) => (
            <li key={d.id} className="flex flex-wrap items-center gap-2 rounded-md border px-3 py-2 text-sm">
              <span className="w-6 text-muted-foreground">{i + 1}.</span>
              <span className="flex-1">{d.name}</span>
              {d.paused && <Etiqueta tono="espera">{t("Pausado")}</Etiqueta>}
              <span className="w-16 text-right text-muted-foreground">+{i * b.stagger_minutes} min</span>
              <Button size="sm" variant="ghost" aria-label={t("Subir")} disabled={i === 0} onClick={() => mover(i, -1)}>↑</Button>
              <Button size="sm" variant="ghost" aria-label={t("Descer")} disabled={i === destinosOrdenados.length - 1} onClick={() => mover(i, 1)}>↓</Button>
              <Button size="sm" variant="ghost" onClick={() => set({ orden: b.orden.filter((x) => x !== d.id) })}>{t("Tirar")}</Button>
            </li>
          ))}
        </ol>
        {libres.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <select className={selector} value="" aria-label={t("Adicionar grupo")} onChange={(e) => e.target.value && set({ orden: [...b.orden, e.target.value] })}>
              <option value="">{t("Adicionar grupo…")}</option>
              {libres.map((d) => (<option key={d.id} value={d.id}>{d.name}</option>))}
            </select>
          </div>
        )}
      </Card>

      <Card className="space-y-3 p-5">
        <div className="font-medium">{t("4. Aprovação")}</div>
        <div className="grid gap-3 md:grid-cols-2">
          <select className={selector} value={b.approval_mode} aria-label={t("Aprovação")} onChange={(e) => set({ approval_mode: e.target.value as "manual" | "auto" })}>
            <option value="manual">{t("Manual: alguém aprova pelo WhatsApp")}</option>
            <option value="auto">{t("Automática: sai sem aprovação")}</option>
          </select>
          {b.approval_mode === "manual" && (
            <select className={selector} value={b.approval_group_id} aria-label={t("Onde chega a pré-visualização")} onChange={(e) => set({ approval_group_id: e.target.value })}>
              <option value="">{t("No chat de quem aprova")}</option>
              {gruposAp.filter((g) => !gruposDeEnvio.has(g.id)).map((g) => (<option key={g.id} value={g.id}>{g.subject ?? g.id}</option>))}
            </select>
          )}
        </div>
        <p className="text-sm text-muted-foreground">
          {b.approval_mode === "manual"
            ? `${t("Pré-visualização")} ${b.approval_group_id ? `${t("em")} «${gruposAp.find((g) => g.id === b.approval_group_id)?.subject ?? ""}»` : t("no chat de quem aprova")} ${t("45 minutos antes de cada horário. Sai se alguém responder OK; se ninguém responder, não sai.")}`
            : t("Sai sem pedir aprovação.")}
        </p>
      </Card>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>{actual && <Button variant="ghost" className="text-destructive" onClick={() => setConfirmar("eliminar")}>{t("Eliminar campanha")}</Button>}</div>
        <div className="flex gap-2">
          <Button asChild variant="outline">
            <Link href="/app/publicaciones/campanas">{t("Cancelar")}</Link>
          </Button>
          <Button disabled={guardando} onClick={() => void guardar()}>{t("Salvar")}</Button>
        </div>
      </div>

      {confirmar === "pausar" && actual && (
        <Confirmar
          abierto
          titulo={actual.paused ? `${t("Retomar")} ${actual.name}` : `${t("Pausar")} ${actual.name}`}
          accion={actual.paused ? t("Retomar campanha") : t("Pausar campanha")}
          peligro={!actual.paused}
          onCerrar={() => setConfirmar(null)}
          onConfirmar={pausar}
        >
          {actual.paused ? (
            <p>{t("Volta a sair nos próximos horários da grade.")} {hoyDeEsta.length > 0 ? `${t("Hoje:")} ${hoyDeEsta.map((e) => e.hora).join(", ")}.` : ""}</p>
          ) : (
            <p>{t("Nada desta campanha sai até você retomá-la. As outras campanhas da marca seguem iguais.")} {hoyDeEsta.length > 0 ? `${t("Hoje deixam de sair:")} ${hoyDeEsta.map((e) => e.hora).join(", ")}.` : ""}</p>
          )}
          <p className="text-muted-foreground">{t("A etiqueta muda e fica registrado no Histórico com o seu nome.")}</p>
        </Confirmar>
      )}
      {confirmar === "eliminar" && actual && (
        <Confirmar abierto titulo={`${t("Eliminar")} ${actual.name}`} accion={t("Eliminar campanha")} peligro onCerrar={() => setConfirmar(null)} onConfirmar={eliminar}>
          <p>{t("A campanha deixa de existir: não sai mais em nenhum horário. Os grupos não mudam e o que já foi publicado fica no Histórico.")}</p>
        </Confirmar>
      )}
      {marca && marca.en_pausa && <p className="text-sm text-muted-foreground">{marca.name} {t("está parada: nada desta campanha sai até retomar a marca em Marcas.")}</p>}
    </div>
  );
}
