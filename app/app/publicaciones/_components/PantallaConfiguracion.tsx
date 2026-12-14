"use client";

/**
 * CONFIGURACIÓN: lo que vale para todas las marcas, campañas y grupos, y se fija una vez:
 * cómo se aprueba, quién aprueba, los avisos por WhatsApp y las reglas generales.
 */
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useT } from "@/hooks/i18n/useT";
import { rotuloDoContato } from "@/lib/contacts/rotulo-do-contato";

import { api, Encabezado, type Campana, type GrupoLibre } from "./comun";

type Aprobador = { id: string; contact_id: string; contacts: { name: string | null; display_name: string | null } | null };
type Contacto = { id: string; display_name?: string | null; name?: string | null };

export function PantallaConfiguracion() {
  const t = useT();
  const [campanas, setCampanas] = useState<Campana[]>([]);
  const [gruposAp, setGruposAp] = useState<GrupoLibre[]>([]);
  const [aprobadores, setAprobadores] = useState<Aprobador[]>([]);
  const [busca, setBusca] = useState("");
  const [encontrados, setEncontrados] = useState<Contacto[]>([]);
  const [erro, setErro] = useState(false);

  const cargar = useCallback(async () => {
    try {
      const [c, g, a] = await Promise.all([
        api<Campana[]>("/api/v1/publicaciones/campanas"),
        api<GrupoLibre[]>("/api/v1/publicaciones/grupos?para=aprobacion"),
        api<Aprobador[]>("/api/v1/publicaciones/aprobadores"),
      ]);
      setCampanas(c);
      setGruposAp(g);
      setAprobadores(a);
    } catch {
      setErro(true);
    }
  }, []);

  useEffect(() => {
    void cargar();
  }, [cargar]);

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
      toast.success(`${rotuloDoContato(c, t)} ${t("agora aprova pelo WhatsApp")}.`);
      setBusca("");
      setEncontrados([]);
      await cargar();
    } catch {
      toast.error(t("Contato inválido ou já cadastrado."));
    }
  }
  async function quitar(a: Aprobador) {
    try {
      await api("/api/v1/publicaciones/aprobadores", { method: "DELETE", body: JSON.stringify({ contact_id: a.contact_id }) });
      toast.success(`${rotuloDoContato(a.contacts, t)} ${t("já não aprova")}.`);
      await cargar();
    } catch {
      toast.error(t("Não foi possível salvar."));
    }
  }

  if (erro) return <p className="text-sm text-destructive">{t("Não foi possível carregar as publicações.")}</p>;

  // El grupo de aprobación se elige en cada campaña; acá se ve cuál usa cada una, junto.
  const usados = new Map<string, number>();
  for (const c of campanas) if (c.approval_mode === "manual" && c.approval_group_id) usados.set(c.approval_group_id, (usados.get(c.approval_group_id) ?? 0) + 1);
  const automaticas = campanas.filter((c) => c.approval_mode === "auto").length;
  const alChat = campanas.filter((c) => c.approval_mode === "manual" && !c.approval_group_id).length;

  return (
    <div className="space-y-4">
      <Encabezado titulo={t("Configuração")} bajada={t("O que vale para todas as marcas, campanhas e grupos. Define-se uma vez.")} />
      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="space-y-3 p-5">
          <div className="font-medium">{t("Aprovação")}</div>
          <dl className="grid grid-cols-[11rem_1fr] gap-x-3 gap-y-2 text-sm">
            <dt className="text-muted-foreground">{t("Grupo de aprovação")}</dt>
            <dd>
              {usados.size === 0 && alChat === 0 && automaticas === 0 && "-"}
              {[...usados.entries()].map(([id, n]) => (
                <div key={id}>«{gruposAp.find((g) => g.id === id)?.subject ?? id}» ({n} {n === 1 ? t("campanha") : t("campanhas")})</div>
              ))}
              {alChat > 0 && <div>{t("No chat de quem aprova")} ({alChat} {alChat === 1 ? t("campanha") : t("campanhas")})</div>}
              {automaticas > 0 && <div>{t("Sem aprovação")} ({automaticas} {automaticas === 1 ? t("campanha") : t("campanhas")})</div>}
              <div className="text-xs text-muted-foreground">{t("Escolhe-se em cada campanha, no passo 4.")}</div>
            </dd>
            <dt className="text-muted-foreground">{t("Pré-visualização")}</dt>
            <dd>{t("45 minutos antes do horário")}</dd>
            <dt className="text-muted-foreground">{t("Se ninguém aprovar")}</dt>
            <dd>{t("Não sai (vence 30 minutos depois do horário)")}</dd>
          </dl>
        </Card>
        <Card className="space-y-3 p-5">
          <div className="font-medium">{t("Quem aprova pelo WhatsApp")}</div>
          <p className="text-sm text-muted-foreground">{t("Só conta quando a pré-visualização vai ao chat de quem aprova. Num grupo de aprovação, vale a primeira resposta OK ou NÃO de quem estiver nele.")}</p>
          <div className="flex flex-wrap gap-2">
            {aprobadores.length === 0 && <span className="text-sm text-muted-foreground">{t("Ninguém ainda.")}</span>}
            {aprobadores.map((a) => (
              <span key={a.id} className="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-sm">
                {rotuloDoContato(a.contacts, t)}
                <Button size="sm" variant="ghost" className="h-6 px-1" onClick={() => void quitar(a)}>{t("Tirar")}</Button>
              </span>
            ))}
          </div>
          <Input placeholder={t("Buscar contato pelo nome…")} value={busca} onChange={(e) => void buscar(e.target.value)} />
          {encontrados.map((c) => (
            <div key={c.id} className="flex items-center justify-between gap-2 text-sm">
              <span>{rotuloDoContato(c, t)}</span>
              <Button size="sm" variant="outline" onClick={() => void agregar(c)}>{t("Adicionar")}</Button>
            </div>
          ))}
        </Card>
        <Card className="space-y-2 p-5">
          <div className="font-medium">{t("Avisos por WhatsApp")}</div>
          <p className="text-sm">{t("Quando uma marca para ou é retomada (por uma pessoa ou pela regra das segundas), chega um aviso no grupo de aprovação das campanhas dessa marca, dizendo quem foi e o que sai hoje. O aviso da regra das segundas chega às 07:00.")}</p>
        </Card>
        <Card className="space-y-1 p-5 text-sm">
          <div className="font-medium">{t("Regras gerais")}</div>
          <div>{t("Horário permitido: 7:00 a 22:00.")}</div>
          <div>{t("O máximo por dia de cada grupo conta todas as campanhas e o que for enviado à mão.")}</div>
          <div>{t("Uma marca parada não envia nada, e o que deixou de sair durante a pausa não sai depois.")}</div>
        </Card>
      </div>
    </div>
  );
}
