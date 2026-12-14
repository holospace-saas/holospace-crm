"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useT } from "@/hooks/i18n/useT";
import { rotuloDoContato } from "@/lib/contacts/rotulo-do-contato";
import { tagDeIdioma } from "@/lib/i18n/datas";
import { useIdioma } from "@/lib/i18n/IdiomaProvider";

type Traductor = ReturnType<typeof useT>;
type Tipo = "price_list_general" | "picks_list" | "product_n";
type Formato = "text" | "image" | "reel";

type Horario = { weekday: number; local_time: string; product_index: number | null };
function Pieza({ url, mime }: { url?: string | null; mime?: string | null }) {
  if (!url || !mime) return null;
  if (mime.startsWith("video/")) return <video src={url} controls preload="metadata" className="max-h-80 rounded-md" />;
  return <img src={url} alt="" className="max-h-80 rounded-md" />;
}

type VistaDeCampana = { disponible: true; texto: string; pieza: { nombre: string; mime: string; bytes: number; url: string } | null } | { disponible: false; motivo: string };

type Campana = {
  id: string;
  name: string;
  source_id: string | null;
  content_type: Tipo;
  format: Formato;
  header_text: string | null;
  footer_text: string | null;
  approval_mode: "manual" | "auto";
  approval_group_id: string | null;
  stagger_minutes: number;
  paused: boolean;
  slots: Horario[];
  targets: Array<{ destination_id: string; list_ref: string | null }>;
};
type Destino = {
  id: string;
  group_id: string;
  name: string;
  daily_cap: number;
  paused: boolean;
  send_until?: string | null;
  group: { subject: string | null } | null;
  campaigns: Array<{ id: string; name: string; paused: boolean; slots: Horario[] }>;
};
type Corrida = {
  id: string;
  destination_id: string;
  campaign_slot_id: string | null;
  campaign_name?: string;
  local_date: string;
  scheduled_for: string;
  state: string;
  state_reason: string | null;
  content: { texto?: string; formato?: string; arquivos?: unknown[]; origem?: { lista?: string | null } } | null;
  pieza_url?: string | null;
  pieza_mime?: string | null;
};
type GrupoLibre = { id: string; subject: string | null };
type Fuente = { id: string; name: string; base_url: string; en_pausa?: boolean; weekly_pause?: boolean };
type Aprobador = { id: string; contact_id: string; contacts: { name: string | null; display_name: string | null } | null };
type Lista = { ref: string; nombre: string };
type Contacto = { id: string; display_name?: string | null; name?: string | null };

type Borrador = {
  id: string | null;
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
  dias: number[];
  horas: Array<{ time: string; product: number }>;
  destinos: Record<string, string>; // destination_id -> list_ref ("" = sin lista)
};

const seletor = "h-9 rounded-md border border-input bg-background px-2 text-sm";

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const r = await fetch(url, { ...init, headers: { "content-type": "application/json", ...(init?.headers ?? {}) } });
  const j = (await r.json().catch(() => null)) as { data?: T; error?: { code?: string; message?: string } } | null;
  if (!r.ok) throw new Error(j?.error?.code ?? "erro");
  return j?.data as T;
}

function nombreDelDia(t: Traductor, n: number): string {
  switch (n) {
    case 1: return t("Seg");
    case 2: return t("Ter");
    case 3: return t("Qua");
    case 4: return t("Qui");
    case 5: return t("Sex");
    case 6: return t("Sáb");
    default: return t("Dom");
  }
}

function nombreDelEstado(t: Traductor, estado: string): string {
  switch (estado) {
    case "preparing": return t("Preparando");
    case "awaiting_approval": return t("Esperando aprovação");
    case "approved": return t("Aprovada");
    case "rejected": return t("Rejeitada");
    case "expired": return t("Vencida");
    case "sending": return t("Enviando");
    case "sent": return t("Enviada");
    case "failed": return t("Falhou");
    default: return t("Pulada");
  }
}

function nombreDelTipo(t: Traductor, tipo: Tipo): string {
  if (tipo === "price_list_general") return t("Lista de preços");
  if (tipo === "picks_list") return t("As 6 da semana");
  return t("Produto da semana");
}

function nombreDelFormato(t: Traductor, f: Formato): string {
  if (f === "text") return t("Texto");
  if (f === "image") return t("Imagem (post)");
  return t("Reel (vídeo)");
}

const hhmm = (v: string) => String(v).slice(0, 5);

function borradorVacio(): Borrador {
  return { id: null, name: "", source_id: "", content_type: "picks_list", format: "text", header_text: "", footer_text: "", approval_mode: "manual", approval_group_id: "", stagger_minutes: 5, paused: false, dias: [1, 3, 5], horas: [{ time: "10:00", product: 1 }], destinos: {} };
}

function aBorrador(c: Campana): Borrador {
  const dias = [...new Set(c.slots.map((s) => s.weekday))].sort();
  const horas = [...new Map(c.slots.map((s) => [hhmm(s.local_time), s.product_index ?? 1])).entries()].map(([time, product]) => ({ time, product }));
  return {
    id: c.id, name: c.name, source_id: c.source_id ?? "", content_type: c.content_type, format: c.format,
    header_text: c.header_text ?? "", footer_text: c.footer_text ?? "", approval_mode: c.approval_mode, approval_group_id: c.approval_group_id ?? "",
    stagger_minutes: c.stagger_minutes, paused: c.paused, dias, horas,
    destinos: Object.fromEntries(c.targets.map((x) => [x.destination_id, x.list_ref ?? ""])),
  };
}

export function PanelDePublicaciones({ podeCriarFonte }: { podeCriarFonte: boolean }) {
  const t = useT();
  const [tab, setTab] = useState<"hoy" | "camp" | "grupos" | "config">("hoy");
  const [campanas, setCampanas] = useState<Campana[]>([]);
  const [destinos, setDestinos] = useState<Destino[]>([]);
  const [corridas, setCorridas] = useState<Corrida[]>([]);
  const [libres, setLibres] = useState<GrupoLibre[]>([]);
  const [gruposAp, setGruposAp] = useState<GrupoLibre[]>([]);
  const [fuentes, setFuentes] = useState<Fuente[]>([]);
  const [aprobadores, setAprobadores] = useState<Aprobador[]>([]);
  const [erro, setErro] = useState(false);

  const recarregar = useCallback(async () => {
    try {
      const [ca, d, co, l, f, ap, ga] = await Promise.all([
        api<Campana[]>("/api/v1/publicaciones/campanas"),
        api<Destino[]>("/api/v1/publicaciones/destinos"),
        api<Corrida[]>("/api/v1/publicaciones/corridas?dias=7"),
        api<GrupoLibre[]>("/api/v1/publicaciones/grupos"),
        api<Fuente[]>("/api/v1/publicaciones/fuentes"),
        api<Aprobador[]>("/api/v1/publicaciones/aprobadores"),
        api<GrupoLibre[]>("/api/v1/publicaciones/grupos?para=aprobacion"),
      ]);
      setGruposAp(ga);
      setCampanas(ca); setDestinos(d); setCorridas(co); setLibres(l); setFuentes(f); setAprobadores(ap);
      setErro(false);
    } catch {
      setErro(true);
    }
  }, []);

  useEffect(() => {
    void recarregar();
  }, [recarregar]);

  const pasos = [
    { ok: fuentes.length > 0, texto: t("Conectar a fonte de conteúdo") },
    { ok: destinos.length > 0, texto: t("Adicionar um grupo") },
    { ok: aprobadores.length > 0, texto: t("Escolher quem aprova") },
    { ok: campanas.length > 0, texto: t("Criar uma campanha") },
  ];
  const faltan = pasos.filter((p) => !p.ok).length;

  const pestana = (id: typeof tab, rotulo: string) => (
    <button
      key={id}
      onClick={() => setTab(id)}
      className={`border-b-2 px-4 py-2 text-sm ${tab === id ? "border-primary font-semibold" : "border-transparent text-muted-foreground"}`}
    >
      {rotulo}
    </button>
  );

  return (
    <div className="space-y-5 p-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">{t("Publicações em grupos")}</h1>
        <p className="text-sm text-muted-foreground">{t("Promoções programadas para grupos de WhatsApp, aprovadas antes de sair. Preços sim, estoque nunca.")}</p>
      </header>
      {erro && <p className="text-sm text-destructive">{t("Não foi possível carregar as publicações.")}</p>}
      {faltan > 0 && (
        <Card className="space-y-1 p-3 text-sm">
          <div className="font-medium">{t("Primeiros passos")}</div>
          {pasos.map((p) => (
            <div key={p.texto} className={p.ok ? "text-muted-foreground" : ""}>{p.ok ? "✓ " : "○ "}{p.texto}</div>
          ))}
        </Card>
      )}
      {fuentes.length > 0 && <Marcas fuentes={fuentes} onCambio={() => void recarregar()} />}
      <div className="flex flex-wrap gap-1 border-b">
        {pestana("hoy", t("Hoje"))}
        {pestana("camp", t("Campanhas"))}
        {pestana("grupos", t("Grupos"))}
        {pestana("config", t("Configuração"))}
      </div>
      {tab === "hoy" && <Hoy corridas={corridas} destinos={destinos} onCambio={() => void recarregar()} />}
      {tab === "camp" && <Campanas campanas={campanas} destinos={destinos} fuentes={fuentes} gruposAp={gruposAp} onCambio={() => void recarregar()} />}
      {tab === "grupos" && <Grupos destinos={destinos} libres={libres} onCambio={() => void recarregar()} />}
      {tab === "config" && <Configuracion fuentes={fuentes} aprobadores={aprobadores} podeCriarFonte={podeCriarFonte} onCambio={() => void recarregar()} />}
    </div>
  );
}

/**
 * Las marcas (fuentes) arriba de todo: los lunes cada una espera hasta que alguien confirme que sus
 * listas están listas. Mientras espera, no sale nada de esa marca en ningún grupo.
 */
function Marcas({ fuentes, onCambio }: { fuentes: Fuente[]; onCambio: () => void }) {
  const t = useT();
  async function cambiar(f: Fuente, cuerpo: Record<string, unknown>) {
    try {
      await api(`/api/v1/publicaciones/fuentes/${f.id}`, { method: "PATCH", body: JSON.stringify(cuerpo) });
      onCambio();
    } catch {
      toast.error(t("Não foi possível salvar."));
    }
  }
  async function todas(accion: "pausar" | "retomar") {
    try {
      for (const f of fuentes) await api(`/api/v1/publicaciones/fuentes/${f.id}`, { method: "PATCH", body: JSON.stringify({ accion }) });
      onCambio();
    } catch {
      toast.error(t("Não foi possível salvar."));
      onCambio();
    }
  }
  const algunaActiva = fuentes.some((f) => !f.en_pausa);
  return (
    <Card className="space-y-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="font-medium">{t("Marcas")}</div>
          <p className="text-sm text-muted-foreground">{t("Enquanto uma marca espera as listas, nada dela sai em nenhum grupo. O que devia sair durante a pausa não sai depois.")}</p>
        </div>
        <Button variant="outline" onClick={() => void todas(algunaActiva ? "pausar" : "retomar")}>{algunaActiva ? t("Pausar tudo") : t("Retomar tudo")}</Button>
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        {fuentes.map((f) => (
          <div key={f.id} className="space-y-2 rounded-md border p-3">
            <div className="flex items-center justify-between gap-2">
              <b>{f.name}</b>
              <Badge variant={f.en_pausa ? "warning" : "success"}>{f.en_pausa ? t("Esperando as listas") : t("Publicando")}</Badge>
            </div>
            <div className="flex flex-wrap items-center gap-3 text-sm">
              {f.en_pausa
                ? <Button size="sm" onClick={() => void cambiar(f, { accion: "retomar" })}>{t("Listas OK, retomar")}</Button>
                : <Button size="sm" variant="outline" onClick={() => void cambiar(f, { accion: "pausar" })}>{t("Pausar")}</Button>}
              <div className="flex items-center gap-2">
                <Switch id={`semanal-${f.id}`} checked={!!f.weekly_pause} onCheckedChange={(v) => void cambiar(f, { weekly_pause: v })} />
                <Label htmlFor={`semanal-${f.id}`}>{t("Pausar toda segunda até confirmar as listas")}</Label>
              </div>
            </div>
          </div>
        ))}
      </div>
    </Card>
  );
}

function Hoy({ corridas, destinos, onCambio }: { corridas: Corrida[]; destinos: Destino[]; onCambio: () => void }) {
  const t = useT();
  const idioma = useIdioma();
  const nombreDelGrupo = (id: string) => destinos.find((d) => d.id === id)?.name ?? "";
  // Una tarjeta por campaña, horario y día: la aprobación vale para todos los grupos con el mismo contenido.
  const tarjetas = useMemo(() => {
    const m = new Map<string, Corrida[]>();
    for (const c of corridas) {
      const k = `${c.campaign_slot_id ?? c.id}|${c.local_date}|${c.content?.origem?.lista ?? ""}`;
      m.set(k, [...(m.get(k) ?? []), c]);
    }
    return [...m.values()].sort((a, b) => (a[0]?.scheduled_for ?? "").localeCompare(b[0]?.scheduled_for ?? "")).reverse();
  }, [corridas]);

  async function resolver(ids: string[], decision: "aprobar" | "rechazar") {
    let fallo = false;
    for (const id of ids) {
      try {
        await api(`/api/v1/publicaciones/corridas/${id}`, { method: "POST", body: JSON.stringify({ decision }) });
      } catch {
        fallo = true;
      }
    }
    if (fallo) toast.error(t("Alguma publicação já não estava esperando aprovação."));
    else toast.success(decision === "aprobar" ? t("Aprovada.") : t("Rejeitada."));
    onCambio();
  }

  if (tarjetas.length === 0) return <p className="text-sm text-muted-foreground">{t("Ainda não há publicações.")}</p>;
  return (
    <div className="space-y-3">
      {tarjetas.map((grupo) => {
        const c = grupo[0]!;
        const pendientes = grupo.filter((x) => x.state === "awaiting_approval").map((x) => x.id);
        return (
          <Card key={c.id} className="space-y-2 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-medium">{c.campaign_name ?? ""} · {new Date(c.scheduled_for).toLocaleString(tagDeIdioma(idioma), { dateStyle: "short", timeStyle: "short", hour12: false })}</div>
              <Badge variant={c.state === "failed" ? "warning" : "neutral"}>{nombreDelEstado(t, c.state)}</Badge>
            </div>
            <div className="text-sm text-muted-foreground">{grupo.map((x) => `${nombreDelGrupo(x.destination_id)} (${nombreDelEstado(t, x.state)})`).join(" · ")}</div>
            <Pieza url={c.pieza_url} mime={c.pieza_mime} />
            {c.content?.texto && <pre className="max-h-72 overflow-auto whitespace-pre-wrap rounded-md bg-muted p-3 text-sm">{c.content.texto}</pre>}
            {pendientes.length > 0 && (
              <div className="flex gap-2">
                <Button size="sm" onClick={() => void resolver(pendientes, "aprobar")}>{t("Aprovar para todos os grupos")}</Button>
                <Button size="sm" variant="outline" onClick={() => void resolver(pendientes, "rechazar")}>{t("Rejeitar")}</Button>
              </div>
            )}
          </Card>
        );
      })}
    </div>
  );
}

function Campanas({ campanas, destinos, fuentes, gruposAp, onCambio }: { campanas: Campana[]; destinos: Destino[]; fuentes: Fuente[]; gruposAp: GrupoLibre[]; onCambio: () => void }) {
  const t = useT();
  const [b, setB] = useState<Borrador | null>(null);
  const [listas, setListas] = useState<Lista[]>([]);
  const [listasFalla, setListasFalla] = useState(false);
  const editorRef = useRef<HTMLDivElement | null>(null);
  const [ver, setVer] = useState<{ id: string; nombre: string; cargando: boolean; datos: VistaDeCampana | null } | null>(null);
  const fuente = b?.source_id;

  useEffect(() => {
    setListas([]);
    setListasFalla(false);
    if (!fuente) return;
    void api<{ listas: Lista[] }>(`/api/v1/publicaciones/fuentes/${fuente}/manifiesto`).then((m) => setListas(m.listas)).catch(() => setListasFalla(true));
  }, [fuente]);

  async function guardar() {
    if (!b) return;
    const slots = b.dias.flatMap((d) => b.horas.map((h) => ({ weekday: d, local_time: h.time, product_index: b.content_type === "product_n" ? h.product : null })));
    const cuerpo = {
      name: b.name, source_id: b.source_id || null, content_type: b.content_type,
      format: b.content_type === "price_list_general" ? "text" : b.format,
      header_text: b.header_text, footer_text: b.footer_text, approval_mode: b.approval_mode, approval_group_id: b.approval_mode === "manual" && b.approval_group_id ? b.approval_group_id : null,
      stagger_minutes: b.stagger_minutes, paused: b.paused, slots,
      targets: Object.entries(b.destinos).map(([destination_id, list_ref]) => ({ destination_id, list_ref: list_ref || null })),
    };
    try {
      await api(b.id ? `/api/v1/publicaciones/campanas/${b.id}` : "/api/v1/publicaciones/campanas", { method: b.id ? "PUT" : "POST", body: JSON.stringify(cuerpo) });
      toast.success(t("Campanha salva."));
      setB(null);
      onCambio();
    } catch (e) {
      toast.error(e instanceof Error && e.message === "horario_ocupado" ? t("Um grupo já recebe outra campanha nesse dia e horário.") : t("A campanha tem algum erro. Revise nome, horários, grupos e listas."));
    }
  }
  async function pausar(c: Campana) {
    try {
      await api(`/api/v1/publicaciones/campanas/${c.id}`, { method: "PATCH", body: JSON.stringify({ paused: !c.paused }) });
      onCambio();
    } catch {
      toast.error(t("Não foi possível salvar."));
    }
  }
  async function eliminar(c: Campana) {
    try {
      await api(`/api/v1/publicaciones/campanas/${c.id}`, { method: "DELETE" });
      setB(null);
      onCambio();
    } catch {
      toast.error(t("Não foi possível salvar."));
    }
  }
  async function verContenido(c: Campana) {
    if (ver?.id === c.id) {
      setVer(null);
      return;
    }
    setVer({ id: c.id, nombre: c.name, cargando: true, datos: null });
    try {
      const datos = await api<VistaDeCampana>(`/api/v1/publicaciones/campanas/${c.id}/vista-previa`);
      setVer({ id: c.id, nombre: c.name, cargando: false, datos });
    } catch {
      setVer({ id: c.id, nombre: c.name, cargando: false, datos: { disponible: false, motivo: "sitio_no_responde" } });
    }
  }
  async function quitar(c: Campana) {
    if (!window.confirm(t("Excluir esta campanha? Os grupos não mudam e o que já foi publicado fica como está."))) return;
    await eliminar(c);
    setVer(null);
  }
  const set = (c: Partial<Borrador>) => setB((x) => (x ? { ...x, ...c } : x));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">{t("Uma campanha é o que se publica, quando e em quais grupos.")}</p>
        <Button onClick={() => { setB(borradorVacio()); setTimeout(() => editorRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 50); }}>{t("Nova campanha")}</Button>
      </div>
      <div className="grid gap-3 md:grid-cols-3">
        {campanas.map((c) => (
          <Card key={c.id} className="space-y-1 p-4">
            <div className="flex items-center justify-between gap-2"><b>{c.name}</b><Badge variant={c.paused ? "warning" : "success"}>{c.paused ? t("Em pausa") : t("Ativa")}</Badge></div>
            <div className="text-sm text-muted-foreground">{nombreDelTipo(t, c.content_type)} · {nombreDelFormato(t, c.format)}</div>
            <div className="text-sm text-muted-foreground">{[...new Set(c.slots.map((s) => s.weekday))].sort((a, b) => a - b).map((d) => nombreDelDia(t, d)).join(" · ")} · {[...new Set(c.slots.map((s) => hhmm(s.local_time)))].join(", ")}</div>
            {c.content_type === "product_n" && <div className="text-sm text-muted-foreground">{[...new Set(c.slots.map((s) => s.product_index).filter((n): n is number => n !== null && n !== undefined))].sort((a, b) => a - b).map((n) => `${t("Produto")} ${n}`).join(", ")}</div>}
            <div className="text-sm text-muted-foreground">{c.targets.length} {c.targets.length === 1 ? t("grupo") : t("grupos")}</div>
            <div className="flex flex-wrap gap-2 pt-1">
              <Button size="sm" variant="outline" onClick={() => { setB(aBorrador(c)); setTimeout(() => editorRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 50); }}>{t("Editar")}</Button>
              <Button size="sm" variant="outline" onClick={() => void verContenido(c)}>{t("Ver conteúdo")}</Button>
              <Button size="sm" variant="ghost" onClick={() => void pausar(c)}>{c.paused ? t("Retomar") : t("Pausar")}</Button>
              <Button size="sm" variant="ghost" onClick={() => void quitar(c)}>{t("Excluir")}</Button>
            </div>
          </Card>
        ))}
      </div>
      {ver && (
        <Card className="space-y-2 p-4">
          <div className="font-medium">{t("O que publicaria hoje")} · {ver.nombre}</div>
          {ver.cargando && <p className="text-sm text-muted-foreground">{t("Trazendo do site…")}</p>}
          {ver.datos && !ver.datos.disponible && <p className="text-sm text-destructive">{t("O site não tem este conteúdo agora.")} ({ver.datos.motivo})</p>}
          {ver.datos?.disponible && (
            <>
              {ver.datos.pieza && (
                <>
                  <p className="text-sm text-muted-foreground">{t("Peça")}: {ver.datos.pieza.nombre} · {ver.datos.pieza.mime}</p>
                  <Pieza url={ver.datos.pieza.url} mime={ver.datos.pieza.mime} />
                </>
              )}
              <pre className="max-h-96 overflow-auto whitespace-pre-wrap rounded-md bg-muted p-3 text-sm">{ver.datos.texto}</pre>
            </>
          )}
        </Card>
      )}
      {b && (
        <Card ref={editorRef} className="space-y-5 p-5">
          <div className="text-lg font-semibold">{b.id ? t("Editar campanha") : t("Nova campanha")}</div>
          <div className="space-y-2">
            <Label>{t("Nome")}</Label>
            <Input value={b.name} onChange={(e) => set({ name: e.target.value })} />
          </div>
          <div className="space-y-2">
            <div className="font-medium">{t("1. O que se publica")}</div>
            <div className="flex flex-wrap gap-2">
              <select className={seletor} value={b.content_type} onChange={(e) => set({ content_type: e.target.value as Tipo, format: e.target.value === "price_list_general" ? "text" : b.format })}>
                <option value="price_list_general">{t("Lista de preços")}</option>
                <option value="picks_list">{t("As 6 da semana")}</option>
                <option value="product_n">{t("Produto da semana")}</option>
              </select>
              <select className={seletor} value={b.format} disabled={b.content_type === "price_list_general"} onChange={(e) => set({ format: e.target.value as Formato })}>
                <option value="text">{t("Texto")}</option>
                <option value="image">{t("Imagem (post)")}</option>
                <option value="reel">{t("Reel (vídeo)")}</option>
              </select>
              <select className={seletor} value={b.source_id} onChange={(e) => set({ source_id: e.target.value })}>
                <option value="">{t("Escolher fonte…")}</option>
                {fuentes.map((f) => (<option key={f.id} value={f.id}>{f.name}</option>))}
              </select>
            </div>
            <Label>{t("Mensagem de cabeçalho (opcional)")}</Label>
            <Input value={b.header_text} onChange={(e) => set({ header_text: e.target.value })} />
            <Label>{t("Mensagem de rodapé (opcional)")}</Label>
            <Input value={b.footer_text} onChange={(e) => set({ footer_text: e.target.value })} />
            <p className="text-xs text-muted-foreground">{t("Em imagem e vídeo, cabeçalho e rodapé saem juntos como legenda do arquivo.")}</p>
          </div>
          <div className="space-y-2">
            <div className="font-medium">{t("2. Quando")}</div>
            <div className="flex flex-wrap gap-1">
              {[1, 2, 3, 4, 5, 6, 7].map((n) => (
                <Button key={n} size="sm" variant={b.dias.includes(n) ? "default" : "outline"} onClick={() => set({ dias: b.dias.includes(n) ? b.dias.filter((x) => x !== n) : [...b.dias, n].sort() })}>{nombreDelDia(t, n)}</Button>
              ))}
            </div>
            {b.horas.map((h, i) => (
              <div key={i} className="flex flex-wrap items-center gap-2">
                <Input className="w-24" value={h.time} aria-label={t("Hora")} onChange={(e) => set({ horas: b.horas.map((x, j) => (j === i ? { ...x, time: e.target.value } : x)) })} />
                {b.content_type === "product_n" && (
                  <select className={seletor} value={h.product} aria-label={t("Produto")} onChange={(e) => set({ horas: b.horas.map((x, j) => (j === i ? { ...x, product: Number(e.target.value) } : x)) })}>
                    {[1, 2, 3, 4, 5, 6].map((n) => (<option key={n} value={n}>{t("Produto")} {n}</option>))}
                  </select>
                )}
                <Button size="sm" variant="ghost" onClick={() => set({ horas: b.horas.filter((_, j) => j !== i) })}>{t("Retirar")}</Button>
              </div>
            ))}
            <Button size="sm" variant="outline" onClick={() => set({ horas: [...b.horas, { time: "18:00", product: 1 }] })}>{t("Adicionar horário")}</Button>
            <p className="text-xs text-muted-foreground">{t("Prepara-se 45 minutos antes. O horário é HH:MM, hora de Buenos Aires.")}</p>
          </div>
          <div className="space-y-2">
            <div className="font-medium">{t("3. Em quais grupos")}</div>
            {destinos.length === 0 && <p className="text-sm text-muted-foreground">{t("Adicione antes um grupo na aba Grupos.")}</p>}
            {destinos.map((d) => {
              const on = d.id in b.destinos;
              return (
                <div key={d.id} className="flex flex-wrap items-center gap-2">
                  <Switch checked={on} aria-label={d.name} onCheckedChange={(v) => { const x = { ...b.destinos }; if (v) x[d.id] = ""; else delete x[d.id]; set({ destinos: x }); }} />
                  <span className="w-48 text-sm">{d.name}</span>
                  {on && b.content_type === "price_list_general" && (
                    <select className={seletor} value={b.destinos[d.id] ?? ""} onChange={(e) => set({ destinos: { ...b.destinos, [d.id]: e.target.value } })}>
                      <option value="">{t("Escolher lista…")}</option>
                      {listas.map((l) => (<option key={l.ref} value={l.ref}>{l.nombre}</option>))}
                    </select>
                  )}
                </div>
              );
            })}
            {listasFalla && b.content_type === "price_list_general" && <p className="text-sm text-destructive">{t("Não foi possível ler as listas do site. Teste a conexão em Configuração.")}</p>}
            <div className="flex items-center gap-2 text-sm">
              <Label>{t("Minutos entre um grupo e outro")}</Label>
              <Input className="w-16" value={String(b.stagger_minutes)} onChange={(e) => set({ stagger_minutes: Math.max(0, Math.min(60, Number(e.target.value) || 0)) })} />
            </div>
          </div>
          <div className="space-y-2">
            <div className="font-medium">{t("4. Aprovação")}</div>
            <select className={seletor} value={b.approval_mode} onChange={(e) => set({ approval_mode: e.target.value as "manual" | "auto" })}>
              <option value="manual">{t("Manual: aprova quem foi escolhido por WhatsApp")}</option>
              <option value="auto">{t("Automática")}</option>
            </select>
            {b.approval_mode === "manual" && (
              <>
                <Label>{t("Onde chega a pré-visualização")}</Label>
                <select className={seletor} value={b.approval_group_id} onChange={(e) => set({ approval_group_id: e.target.value })}>
                  <option value="">{t("No chat de quem aprova")}</option>
                  {gruposAp.filter((g) => !Object.keys(b.destinos).some((id) => destinos.find((d) => d.id === id)?.group_id === g.id)).map((g) => (
                    <option key={g.id} value={g.id}>{g.subject ?? g.id}</option>
                  ))}
                </select>
                <p className="text-xs text-muted-foreground">{b.approval_group_id ? t("No grupo, vale a primeira resposta SIM ou NÃO de quem esteja nele.") : t("Só quem foi escolhido como aprovador pode responder.")}</p>
              </>
            )}
            <p className="text-xs text-muted-foreground">{t("Uma só aprovação vale para todos os grupos com o mesmo conteúdo.")}</p>
          </div>
          <div className="flex gap-2">
            <Button onClick={() => void guardar()}>{t("Salvar campanha")}</Button>
            <Button variant="outline" onClick={() => setB(null)}>{t("Cancelar")}</Button>
            {b.id && <Button variant="ghost" onClick={() => { const c = campanas.find((x) => x.id === b.id); if (c) void eliminar(c); }}>{t("Eliminar campanha")}</Button>}
          </div>
        </Card>
      )}
    </div>
  );
}

function Grupos({ destinos, libres, onCambio }: { destinos: Destino[]; libres: GrupoLibre[]; onCambio: () => void }) {
  const t = useT();
  const [abierto, setAbierto] = useState(false);

  async function agregar(g: GrupoLibre) {
    try {
      await api("/api/v1/publicaciones/destinos", { method: "POST", body: JSON.stringify({ group_id: g.id, name: g.subject ?? "Grupo" }) });
      onCambio();
    } catch {
      toast.error(t("Não foi possível salvar."));
    }
  }
  async function cambiar(d: Destino, c: Record<string, unknown>) {
    try {
      await api(`/api/v1/publicaciones/destinos/${d.id}`, { method: "PATCH", body: JSON.stringify(c) });
      onCambio();
    } catch {
      toast.error(t("Não foi possível salvar."));
    }
  }
  async function quitar(d: Destino) {
    try {
      await api(`/api/v1/publicaciones/destinos/${d.id}`, { method: "DELETE" });
      onCambio();
    } catch {
      toast.error(t("Não foi possível salvar."));
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="max-w-2xl text-sm text-muted-foreground">{t("São os grupos de WhatsApp em que o número conectado está e que você escolheu para publicar. Os grupos não se criam aqui: criam-se no WhatsApp e se ligam em Conexões › Grupos.")}</p>
        <Button onClick={() => setAbierto(!abierto)}>{t("Adicionar grupo")}</Button>
      </div>
      {abierto && (
        <Card className="space-y-2 p-4">
          <div className="font-medium">{t("Grupos do seu número que ainda não usa para publicar")}</div>
          {libres.length === 0 && <p className="text-sm text-muted-foreground">{t("Nenhum. Ligue o grupo em Conexões › Grupos para que apareça aqui.")}</p>}
          {libres.map((g) => (
            <div key={g.id} className="flex items-center justify-between gap-2 text-sm">
              <span>{g.subject ?? g.id}</span>
              <Button size="sm" variant="outline" onClick={() => void agregar(g)}>{t("Adicionar")}</Button>
            </div>
          ))}
        </Card>
      )}
      <div className="grid gap-3 md:grid-cols-2">
        {destinos.map((d) => (
          <Card key={d.id} className="space-y-2 p-4">
            <div className="flex items-center justify-between gap-2"><b>{d.name}</b><Badge variant={d.paused ? "warning" : "success"}>{d.paused ? t("Em pausa") : t("Ativo")}</Badge></div>
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <Label htmlFor={`cap-${d.id}`}>{t("Máximo por dia")}</Label>
              <Input id={`cap-${d.id}`} className="w-16" defaultValue={String(d.daily_cap)} onBlur={(e) => Number(e.target.value) >= 1 && Number(e.target.value) !== d.daily_cap && void cambiar(d, { daily_cap: Number(e.target.value) })} />
              <Label htmlFor={`ate-${d.id}`}>{t("Nada depois das")}</Label>
              <Input
                id={`ate-${d.id}`}
                type="time"
                className="w-28"
                defaultValue={d.send_until ? hhmm(d.send_until) : ""}
                onBlur={(e) => {
                  const v = e.target.value ? e.target.value.slice(0, 5) : null;
                  if (v !== (d.send_until ? hhmm(d.send_until) : null)) void cambiar(d, { send_until: v });
                }}
              />
              <Button size="sm" variant="ghost" onClick={() => void cambiar(d, { paused: !d.paused })}>{d.paused ? t("Retomar") : t("Pausar")}</Button>
              <Button size="sm" variant="ghost" onClick={() => void quitar(d)}>{t("Tirar de Publicações")}</Button>
            </div>
            <div className="text-xs text-muted-foreground">{t("Chega a este grupo (calculado a partir das campanhas)")}</div>
            {d.campaigns.length === 0 && <div className="text-sm">{t("Nenhuma campanha ainda.")}</div>}
            {d.campaigns.map((c) => (
              <div key={c.id} className="text-sm">{c.name} · {c.slots.map((s) => `${nombreDelDia(t, s.weekday)} ${hhmm(s.local_time)}`).join(", ")}{c.paused ? ` (${t("Em pausa")})` : ""}</div>
            ))}
          </Card>
        ))}
      </div>
    </div>
  );
}

function Configuracion({ fuentes, aprobadores, podeCriarFonte, onCambio }: { fuentes: Fuente[]; aprobadores: Aprobador[]; podeCriarFonte: boolean; onCambio: () => void }) {
  const t = useT();
  const [nombre, setNombre] = useState("");
  const [url, setUrl] = useState("");
  const [clave, setClave] = useState("");
  const [busca, setBusca] = useState("");
  const [encontrados, setEncontrados] = useState<Contacto[]>([]);

  async function crearFuente() {
    try {
      await api("/api/v1/publicaciones/fuentes", { method: "POST", body: JSON.stringify({ name: nombre, base_url: url, api_key: clave }) });
      setNombre(""); setUrl(""); setClave("");
      onCambio();
    } catch {
      toast.error(t("Não foi possível salvar. Confira o endereço (https) e a chave."));
    }
  }
  async function probar(f: Fuente) {
    try {
      const m = await api<{ listas: Lista[] }>(`/api/v1/publicaciones/fuentes/${f.id}/manifiesto`);
      toast.success(`${t("Conectado")}: ${m.listas.length} ${t("listas")}`);
    } catch {
      toast.error(t("Não foi possível ler o site."));
    }
  }
  async function buscar(texto: string) {
    setBusca(texto);
    if (texto.trim().length < 2) return setEncontrados([]);
    try {
      setEncontrados(await api<Contacto[]>(`/api/v1/contacts?search=${encodeURIComponent(texto.trim())}&limit=5`));
    } catch {
      setEncontrados([]);
    }
  }
  async function agregar(c: Contacto) {
    try {
      await api("/api/v1/publicaciones/aprobadores", { method: "POST", body: JSON.stringify({ contact_id: c.id }) });
      setBusca(""); setEncontrados([]);
      onCambio();
    } catch {
      toast.error(t("Contato inválido ou já cadastrado."));
    }
  }
  async function quitar(a: Aprobador) {
    try {
      await api("/api/v1/publicaciones/aprobadores", { method: "DELETE", body: JSON.stringify({ contact_id: a.contact_id }) });
      onCambio();
    } catch {
      toast.error(t("Não foi possível salvar."));
    }
  }

  return (
    <div className="grid gap-4 md:grid-cols-2">
      <Card className="space-y-3 p-4">
        <div className="font-medium">{t("Fonte de conteúdo")}</div>
        <p className="text-sm text-muted-foreground">{t("O site de onde saem listas, preços e peças (somente leitura).")}</p>
        {fuentes.map((f) => (
          <div key={f.id} className="flex items-center justify-between gap-2 text-sm"><span>{f.name} · {f.base_url}</span><Button size="sm" variant="outline" onClick={() => void probar(f)}>{t("Testar conexão")}</Button></div>
        ))}
        {podeCriarFonte && (
          <div className="space-y-2">
            <Input placeholder={t("Nome")} value={nombre} onChange={(e) => setNombre(e.target.value)} />
            <Input placeholder="https://" value={url} onChange={(e) => setUrl(e.target.value)} />
            <Input type="password" placeholder={t("Chave (guardada cifrada, não volta a aparecer)")} value={clave} onChange={(e) => setClave(e.target.value)} />
            <Button size="sm" disabled={!nombre || !url || clave.length < 16} onClick={() => void crearFuente()}>{t("Conectar fonte")}</Button>
          </div>
        )}
      </Card>
      <Card className="space-y-3 p-4">
        <div className="font-medium">{t("Quem aprova pelo WhatsApp")}</div>
        <div className="flex flex-wrap gap-2">
          {aprobadores.map((a) => (
            <Badge key={a.id} variant="neutral">{rotuloDoContato(a.contacts, t)}<button className="ml-2" onClick={() => void quitar(a)} aria-label={t("Retirar")}>×</button></Badge>
          ))}
        </div>
        <Input placeholder={t("Buscar contato pelo nome…")} value={busca} onChange={(e) => void buscar(e.target.value)} />
        {encontrados.map((c) => (
          <div key={c.id} className="flex items-center justify-between gap-2 text-sm"><span>{rotuloDoContato(c, t)}</span><Button size="sm" variant="outline" onClick={() => void agregar(c)}>{t("Adicionar")}</Button></div>
        ))}
        <p className="text-xs text-muted-foreground">{t("Quem aprova recebe a pré-visualização no próprio chat e responde citando-a com ok ou não.")}</p>
      </Card>
      <Card className="space-y-1 p-4 text-sm md:col-span-2">
        <div className="font-medium">{t("Regras gerais")}</div>
        <div>{t("Prepara-se 45 minutos antes do horário.")}</div>
        <div>{t("Se ninguém aprovar a tempo, vence sem enviar.")}</div>
        <div>{t("Horário permitido: 7:00 a 22:00.")}</div>
        <div>{t("O máximo por dia vale por grupo e conta todas as campanhas e o que for enviado à mão.")}</div>
      </Card>
    </div>
  );
}
