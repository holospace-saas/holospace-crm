"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useT } from "@/hooks/i18n/useT";

type Slot = {
  weekday: number;
  local_time: string;
  content_type: "price_list_general" | "picks_list" | "product_n";
  product_index: number | null;
  list_ref: string | null;
  format: "text" | "image" | "reel";
  approval_mode: "manual" | "auto";
  enabled: boolean;
};
type Destino = {
  id: string;
  name: string;
  daily_cap: number;
  paused: boolean;
  source_id: string | null;
  group: { subject: string | null } | null;
  slots: Slot[];
};
type Corrida = { id: string; destination_id: string; local_date: string; scheduled_for: string; state: string; state_reason: string | null };
type Grupo = { id: string; subject: string | null };
type Fuente = { id: string; name: string };
type Aprobador = { id: string; contact_id: string; contacts: { name: string | null; display_name: string | null } | null };
type Lista = { ref: string; nombre: string };

type Traductor = ReturnType<typeof useT>;

function nombreDelDia(t: Traductor, n: number): string {
  switch (n) {
    case 1: return t("Segunda");
    case 2: return t("Terça");
    case 3: return t("Quarta");
    case 4: return t("Quinta");
    case 5: return t("Sexta");
    case 6: return t("Sábado");
    default: return t("Domingo");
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
    default: return estado;
  }
}

function normalizar(s: Slot): Slot {
  return {
    weekday: s.weekday,
    local_time: String(s.local_time).slice(0, 5),
    content_type: s.content_type,
    product_index: s.product_index,
    list_ref: s.list_ref,
    format: s.format,
    approval_mode: s.approval_mode,
    enabled: s.enabled,
  };
}

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const r = await fetch(url, { ...init, headers: { "content-type": "application/json", ...(init?.headers ?? {}) } });
  const j = (await r.json().catch(() => null)) as { data?: T; error?: { message?: string } } | null;
  if (!r.ok) throw new Error(j?.error?.message ?? "erro");
  return j?.data as T;
}

const seletor = "h-9 rounded-md border border-input bg-background px-2 text-sm";

export function PanelDePublicaciones({ funcionActiva, podeLigar }: { funcionActiva: boolean; podeLigar: boolean }) {
  const t = useT();
  const [ativa, setAtiva] = useState(funcionActiva);
  const [destinos, setDestinos] = useState<Destino[]>([]);
  const [corridas, setCorridas] = useState<Corrida[]>([]);
  const [grupos, setGrupos] = useState<Grupo[]>([]);
  const [fuentes, setFuentes] = useState<Fuente[]>([]);
  const [erro, setErro] = useState<string | null>(null);

  const recarregar = useCallback(async () => {
    try {
      const [d, c, g, f] = await Promise.all([
        api<Destino[]>("/api/v1/publicaciones/destinos"),
        api<Corrida[]>("/api/v1/publicaciones/corridas?dias=7"),
        api<Grupo[]>("/api/v1/publicaciones/grupos"),
        api<Fuente[]>("/api/v1/publicaciones/fuentes"),
      ]);
      setDestinos(d);
      setCorridas(c);
      setGrupos(g);
      setFuentes(f);
      setErro(null);
    } catch {
      setErro(t("Não foi possível carregar as publicações."));
    }
  }, [t]);

  useEffect(() => {
    void recarregar();
  }, [recarregar]);

  async function alternarFuncao(v: boolean) {
    try {
      await api("/api/v1/publicaciones/funcion", { method: "PUT", body: JSON.stringify({ enabled: v }) });
      setAtiva(v);
    } catch {
      toast.error(t("Não foi possível salvar."));
    }
  }

  async function resolver(id: string, decision: "aprobar" | "rechazar") {
    try {
      await api(`/api/v1/publicaciones/corridas/${id}`, { method: "POST", body: JSON.stringify({ decision }) });
      toast.success(decision === "aprobar" ? t("Aprovada.") : t("Rejeitada."));
    } catch {
      toast.error(t("Essa publicação já não está esperando aprovação."));
    }
    void recarregar();
  }

  const nomeDe = (id: string) => destinos.find((d) => d.id === id)?.name ?? "";

  return (
    <div className="space-y-6 p-6">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold tracking-tight">{t("Publicações em grupos")}</h1>
          <p className="text-sm text-muted-foreground">
            {t("Promoções programadas para grupos de WhatsApp, aprovadas antes de sair. Preços sim, estoque nunca.")}
          </p>
        </div>
        {podeLigar && (
          <div className="flex items-center gap-2">
            <Switch checked={ativa} onCheckedChange={(v) => void alternarFuncao(v)} id="funcao" />
            <Label htmlFor="funcao">{t("Função ligada")}</Label>
          </div>
        )}
      </header>

      {erro && <p className="text-sm text-destructive">{erro}</p>}
      {!ativa && <p className="text-sm text-muted-foreground">{t("Ligue a função para que as publicações comecem a ser preparadas.")}</p>}

      <section className="space-y-2">
        <h2 className="text-lg font-medium">{t("Últimos 7 dias")}</h2>
        {corridas.length === 0 && <p className="text-sm text-muted-foreground">{t("Ainda não há publicações.")}</p>}
        {corridas.map((c) => (
          <Card key={c.id} className="flex items-center justify-between gap-3 p-3">
            <div className="min-w-0 text-sm">
              <div className="font-medium">{nomeDe(c.destination_id)}</div>
              <div className="text-muted-foreground">{new Date(c.scheduled_for).toLocaleString()}</div>
            </div>
            <div className="flex items-center gap-2">
              <Badge variant={c.state === "failed" ? "warning" : "neutral"}>{nombreDelEstado(t, c.state)}</Badge>
              {c.state === "awaiting_approval" && (
                <>
                  <Button size="sm" onClick={() => void resolver(c.id, "aprobar")}>{t("Aprovar")}</Button>
                  <Button size="sm" variant="outline" onClick={() => void resolver(c.id, "rechazar")}>{t("Rejeitar")}</Button>
                </>
              )}
            </div>
          </Card>
        ))}
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-medium">{t("Grupos de destino")}</h2>
        {destinos.map((d) => (
          <TarjetaDeDestino key={d.id} destino={d} onCambio={() => void recarregar()} />
        ))}
        <NuevoDestino grupos={grupos} fuentes={fuentes} onCreado={() => void recarregar()} />
      </section>
    </div>
  );
}

function NuevoDestino({ grupos, fuentes, onCreado }: { grupos: Grupo[]; fuentes: Fuente[]; onCreado: () => void }) {
  const t = useT();
  const [grupo, setGrupo] = useState("");
  const [fuente, setFuente] = useState("");
  const [nombre, setNombre] = useState("");

  if (grupos.length === 0) {
    return <p className="text-sm text-muted-foreground">{t("Para adicionar um grupo, ligue-o antes em Conexões › Grupos.")}</p>;
  }
  async function criar() {
    try {
      await api("/api/v1/publicaciones/destinos", {
        method: "POST",
        body: JSON.stringify({ group_id: grupo, source_id: fuente || null, name: nombre || grupos.find((g) => g.id === grupo)?.subject || "Grupo" }),
      });
      setGrupo("");
      setNombre("");
      onCreado();
    } catch {
      toast.error(t("Não foi possível salvar."));
    }
  }
  return (
    <Card className="flex flex-wrap items-end gap-2 p-3">
      <div className="space-y-1">
        <Label>{t("Grupo")}</Label>
        <select className={seletor} value={grupo} onChange={(e) => setGrupo(e.target.value)}>
          <option value="">{t("Escolher…")}</option>
          {grupos.map((g) => (
            <option key={g.id} value={g.id}>{g.subject ?? g.id}</option>
          ))}
        </select>
      </div>
      <div className="space-y-1">
        <Label>{t("Fonte de conteúdo")}</Label>
        <select className={seletor} value={fuente} onChange={(e) => setFuente(e.target.value)}>
          <option value="">{t("Sem fonte")}</option>
          {fuentes.map((f) => (
            <option key={f.id} value={f.id}>{f.name}</option>
          ))}
        </select>
      </div>
      <div className="space-y-1">
        <Label>{t("Nome")}</Label>
        <Input value={nombre} onChange={(e) => setNombre(e.target.value)} />
      </div>
      <Button disabled={!grupo} onClick={() => void criar()}>{t("Adicionar grupo")}</Button>
    </Card>
  );
}

function TarjetaDeDestino({ destino, onCambio }: { destino: Destino; onCambio: () => void }) {
  const t = useT();
  const [slots, setSlots] = useState<Slot[]>(destino.slots.map(normalizar));
  const [aprobadores, setAprobadores] = useState<Aprobador[]>([]);
  const [listas, setListas] = useState<Lista[]>([]);
  const [contacto, setContacto] = useState("");
  const [cap, setCap] = useState(String(destino.daily_cap));

  useEffect(() => {
    void api<Aprobador[]>(`/api/v1/publicaciones/destinos/${destino.id}/aprobadores`).then(setAprobadores).catch(() => undefined);
    if (destino.source_id) {
      void api<{ listas: Lista[] }>(`/api/v1/publicaciones/fuentes/${destino.source_id}/manifiesto`)
        .then((m) => setListas(m.listas))
        .catch(() => undefined);
    }
  }, [destino.id, destino.source_id]);

  async function parche(c: Record<string, unknown>) {
    try {
      await api(`/api/v1/publicaciones/destinos/${destino.id}`, { method: "PATCH", body: JSON.stringify(c) });
      onCambio();
    } catch {
      toast.error(t("Não foi possível salvar."));
    }
  }
  async function guardarGrade() {
    try {
      await api(`/api/v1/publicaciones/destinos/${destino.id}/grade`, { method: "PUT", body: JSON.stringify({ slots }) });
      toast.success(t("Grade salva."));
      onCambio();
    } catch {
      toast.error(t("A grade tem algum erro. Revise horários repetidos e listas."));
    }
  }
  async function agregarAprobador() {
    try {
      await api(`/api/v1/publicaciones/destinos/${destino.id}/aprobadores`, { method: "POST", body: JSON.stringify({ contact_id: contacto.trim() }) });
      setContacto("");
      setAprobadores(await api<Aprobador[]>(`/api/v1/publicaciones/destinos/${destino.id}/aprobadores`));
    } catch {
      toast.error(t("Contato inválido ou já cadastrado."));
    }
  }
  async function quitarAprobador(contactId: string) {
    try {
      await api(`/api/v1/publicaciones/destinos/${destino.id}/aprobadores`, { method: "DELETE", body: JSON.stringify({ contact_id: contactId }) });
      setAprobadores((a) => a.filter((x) => x.contact_id !== contactId));
    } catch {
      toast.error(t("Não foi possível salvar."));
    }
  }
  const mudar = (i: number, c: Partial<Slot>) => setSlots((s) => s.map((x, j) => (j === i ? { ...x, ...c } : x)));

  return (
    <Card className="space-y-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="font-medium">{destino.name}</div>
          <div className="text-sm text-muted-foreground">{destino.group?.subject}</div>
        </div>
        <div className="flex items-center gap-3">
          <Label htmlFor={`cap-${destino.id}`}>{t("Máximo por dia")}</Label>
          <Input id={`cap-${destino.id}`} className="w-16" value={cap} onChange={(e) => setCap(e.target.value)} onBlur={() => Number(cap) >= 1 && void parche({ daily_cap: Number(cap) })} />
          <Switch checked={!destino.paused} onCheckedChange={(v) => void parche({ paused: !v })} aria-label={t("Ativo")} />
          <span className="text-sm">{destino.paused ? t("Em pausa") : t("Ativo")}</span>
        </div>
      </div>

      <div className="space-y-2">
        <div className="text-sm font-medium">{t("Quem aprova pelo WhatsApp")}</div>
        <div className="flex flex-wrap gap-2">
          {aprobadores.map((a) => (
            <Badge key={a.id} variant="neutral">
              {a.contacts?.display_name ?? a.contacts?.name ?? a.contact_id}
              <button className="ml-2" onClick={() => void quitarAprobador(a.contact_id)} aria-label={t("Retirar")}>×</button>
            </Badge>
          ))}
        </div>
        <div className="flex gap-2">
          <Input placeholder={t("ID do contato")} value={contacto} onChange={(e) => setContacto(e.target.value)} />
          <Button variant="outline" disabled={!contacto.trim()} onClick={() => void agregarAprobador()}>{t("Adicionar")}</Button>
        </div>
      </div>

      <div className="space-y-2">
        <div className="text-sm font-medium">{t("Grade semanal")}</div>
        {slots.map((s, i) => (
          <div key={i} className="flex flex-wrap items-center gap-2">
            <select className={seletor} value={s.weekday} onChange={(e) => mudar(i, { weekday: Number(e.target.value) })}>
              {[1, 2, 3, 4, 5, 6, 7].map((n) => (
                <option key={n} value={n}>{nombreDelDia(t, n)}</option>
              ))}
            </select>
            <Input className="w-24" value={s.local_time} onChange={(e) => mudar(i, { local_time: e.target.value })} aria-label={t("Hora")} />
            <select
              className={seletor}
              value={s.content_type}
              onChange={(e) => {
                const ct = e.target.value as Slot["content_type"];
                mudar(i, { content_type: ct, product_index: ct === "product_n" ? 1 : null, format: ct === "price_list_general" ? "text" : s.format });
              }}
            >
              <option value="price_list_general">{t("Lista de preços")}</option>
              <option value="picks_list">{t("Lista das 6 da semana")}</option>
              <option value="product_n">{t("Produto da semana")}</option>
            </select>
            {s.content_type === "product_n" && (
              <select className={seletor} value={s.product_index ?? 1} onChange={(e) => mudar(i, { product_index: Number(e.target.value) })}>
                {[1, 2, 3, 4, 5, 6].map((n) => (
                  <option key={n} value={n}>{n}</option>
                ))}
              </select>
            )}
            {s.content_type === "price_list_general" && (
              <select className={seletor} value={s.list_ref ?? ""} onChange={(e) => mudar(i, { list_ref: e.target.value || null })}>
                <option value="">{t("Escolher lista…")}</option>
                {listas.map((l) => (
                  <option key={l.ref} value={l.ref}>{l.nombre}</option>
                ))}
              </select>
            )}
            <select className={seletor} value={s.format} disabled={s.content_type === "price_list_general"} onChange={(e) => mudar(i, { format: e.target.value as Slot["format"] })}>
              <option value="text">{t("Texto")}</option>
              <option value="image">{t("Imagem")}</option>
              <option value="reel">{t("Reel")}</option>
            </select>
            <select className={seletor} value={s.approval_mode} onChange={(e) => mudar(i, { approval_mode: e.target.value as Slot["approval_mode"] })}>
              <option value="manual">{t("Aprovação manual")}</option>
              <option value="auto">{t("Automática")}</option>
            </select>
            <Button variant="ghost" size="sm" onClick={() => setSlots((x) => x.filter((_, j) => j !== i))}>{t("Retirar")}</Button>
          </div>
        ))}
        <div className="flex gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => setSlots((x) => [...x, { weekday: 1, local_time: "10:00", content_type: "picks_list", product_index: null, list_ref: null, format: "text", approval_mode: "manual", enabled: true }])}
          >
            {t("Adicionar horário")}
          </Button>
          <Button size="sm" onClick={() => void guardarGrade()}>{t("Salvar grade")}</Button>
        </div>
      </div>
    </Card>
  );
}
