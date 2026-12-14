"use client";

/**
 * MARCAS: cada marca publica o está frenada. Frenada, no sale nada de ella a ningún grupo.
 * El estado es la etiqueta (con desde cuándo y quién); cambiarlo es el botón «Reanudar X» o
 * «Frenar X», que antes dice qué va a pasar hoy. La regla de los lunes es un interruptor.
 */
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useT } from "@/hooks/i18n/useT";

import { api, Confirmar, diaYHora, Encabezado, Etiqueta, type Campana, type Envio, type Hoy, type Marca } from "./comun";

type Resultado = Marca & { aviso: { enviado: true; grupos: string[] } | { enviado: false; motivo: string } | null };

export function PantallaMarcas({ puedeConectar }: { puedeConectar: boolean }) {
  const t = useT();
  const [marcas, setMarcas] = useState<Marca[] | null>(null);
  const [campanas, setCampanas] = useState<Campana[]>([]);
  const [hoy, setHoy] = useState<Hoy | null>(null);
  const [listas, setListas] = useState<Record<string, number | "error">>({});
  const [cambio, setCambio] = useState<Marca | null>(null);
  const [erro, setErro] = useState(false);

  const cargar = useCallback(async () => {
    try {
      const [m, c, h] = await Promise.all([api<Marca[]>("/api/v1/publicaciones/fuentes"), api<Campana[]>("/api/v1/publicaciones/campanas"), api<Hoy>("/api/v1/publicaciones/hoy")]);
      setMarcas(m);
      setCampanas(c);
      setHoy(h);
      setErro(false);
    } catch {
      setErro(true);
    }
  }, []);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  async function probar(m: Marca) {
    try {
      const r = await api<{ listas: unknown[] }>(`/api/v1/publicaciones/fuentes/${m.id}/manifiesto`);
      setListas((x) => ({ ...x, [m.id]: r.listas.length }));
    } catch {
      setListas((x) => ({ ...x, [m.id]: "error" }));
    }
  }

  async function regla(m: Marca, valor: boolean) {
    try {
      await api(`/api/v1/publicaciones/fuentes/${m.id}`, { method: "PATCH", body: JSON.stringify({ weekly_pause: valor }) });
      toast.success(valor ? `${m.name}: ${t("vai parar toda segunda às 00:00 até ser retomada.")}` : `${m.name}: ${t("já não para sozinha às segundas.")}`);
      await cargar();
    } catch {
      toast.error(t("Não foi possível salvar."));
    }
  }

  async function cambiar(m: Marca) {
    const accion = m.en_pausa ? "retomar" : "pausar";
    try {
      const r = await api<Resultado>(`/api/v1/publicaciones/fuentes/${m.id}`, { method: "PATCH", body: JSON.stringify({ accion }) });
      const aviso = r.aviso;
      const queAviso = aviso?.enviado ? `${t("Aviso enviado a")} «${aviso.grupos.join("», «")}».` : aviso && !aviso.enviado ? t("O aviso por WhatsApp não pôde ser enviado.") : "";
      const texto = `${accion === "retomar" ? `${m.name} ${t("retomada")}` : `${m.name} ${t("parada")}`}. ${queAviso}`.trim();
      // Si el aviso no salió, que se note: el cambio quedó hecho, pero nadie se enteró por WhatsApp.
      if (aviso && !aviso.enviado) toast.warning(texto);
      else toast.success(texto);
      setCambio(null);
      await cargar();
    } catch {
      toast.error(t("Não foi possível salvar."));
    }
  }

  if (erro) return <p className="text-sm text-destructive">{t("Não foi possível carregar as publicações.")}</p>;
  if (!marcas || !hoy) return <p className="text-sm text-muted-foreground">{t("Carregando…")}</p>;

  const ahora = Date.parse(hoy.ahora);
  const restantes = (m: Marca): Envio[] =>
    hoy.envios.filter((e) => e.marcaId === m.id && Date.parse(e.salida) > ahora && e.grupos > 0 && !["enviada", "rechazada", "no_salio", "pausada"].includes(e.estado));
  const yaNoSalen = (m: Marca): Envio[] => hoy.envios.filter((e) => e.marcaId === m.id && e.estado === "no_salio" && e.motivo === "marca_en_pausa");
  const maxGrupos = (xs: Envio[]) => Math.max(0, ...xs.map((x) => x.grupos));

  return (
    <div className="space-y-4">
      <Encabezado titulo={t("Marcas")} bajada={t("Cada marca publica ou está parada. Parada, nada dela sai para nenhum grupo.")} />
      <div className="grid gap-4 lg:grid-cols-2">
        {marcas.map((m) => {
          const deLaMarca = campanas.filter((c) => c.source_id === m.id);
          const grupos = new Set(deLaMarca.flatMap((c) => c.targets.map((x) => x.destination_id)));
          return (
            <Card key={m.id} className="space-y-4 p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <span className="text-lg font-semibold">{m.name}</span>
                    <Etiqueta tono={m.en_pausa ? "espera" : "ok"}>{m.en_pausa ? t("Parada") : t("Publicando")}</Etiqueta>
                  </div>
                  <p className="text-sm">
                    {m.en_pausa ? t("Parada desde") : t("Publicando desde")} {m.estado_desde ? diaYHora(t, m.estado_desde) : ""}
                    {m.estado_por === "regla_de_los_lunes" ? `, ${t("pela regra das segundas")}` : m.estado_quien ? `, ${m.en_pausa ? t("parada por") : t("retomada por")} ${m.estado_quien}` : ""}.
                  </p>
                  <p className="text-sm text-muted-foreground">
                    {m.en_pausa
                      ? t("Toque em Retomar quando as listas desta semana estiverem carregadas no site. Antes, não.")
                      : t("Você não precisa fazer nada. Pare só se for preciso cortar os envios (por exemplo, um preço errado).")}
                  </p>
                </div>
                <Button variant={m.en_pausa ? "default" : "outline"} onClick={() => setCambio(m)}>
                  {m.en_pausa ? `${t("Retomar")} ${m.name}` : `${t("Parar")} ${m.name}`}
                </Button>
              </div>
              <dl className="grid grid-cols-[10rem_1fr] gap-x-3 gap-y-2 border-t pt-4 text-sm">
                <dt className="text-muted-foreground">{t("Site")}</dt>
                <dd className="flex flex-wrap items-center gap-2">
                  {m.base_url.replace(/^https?:\/\//, "")}
                  {listas[m.id] === "error" && <Etiqueta tono="error">{t("Não responde")}</Etiqueta>}
                  {typeof listas[m.id] === "number" && <Etiqueta tono="ok">{t("Conectado")}: {listas[m.id]} {t("listas")}</Etiqueta>}
                  <Button size="sm" variant="ghost" onClick={() => void probar(m)}>{t("Testar conexão")}</Button>
                </dd>
                <dt className="text-muted-foreground">{t("Regra das segundas")}</dt>
                <dd className="flex items-center gap-2">
                  <Switch id={`regla-${m.id}`} checked={m.weekly_pause} onCheckedChange={(v) => void regla(m, v)} />
                  <Label htmlFor={`regla-${m.id}`} className="font-normal">{t("Parar toda segunda às 00:00 até ser retomada")}</Label>
                </dd>
                <dt className="text-muted-foreground">{t("Campanhas")}</dt>
                <dd>{deLaMarca.length}</dd>
                <dt className="text-muted-foreground">{t("Grupos")}</dt>
                <dd>{grupos.size}</dd>
              </dl>
            </Card>
          );
        })}
      </div>
      <p className="text-xs text-muted-foreground">{t("Botão = muda o estado e antes pede confirmação. Interruptor = regra que se define uma vez. O estado é sempre a etiqueta de cor.")}</p>

      {puedeConectar && <ConectarMarca onListo={() => void cargar()} />}

      {cambio && (
        <Confirmar
          abierto
          titulo={cambio.en_pausa ? `${t("Retomar")} ${cambio.name}` : `${t("Parar")} ${cambio.name}`}
          accion={cambio.en_pausa ? `${t("Retomar")} ${cambio.name}` : `${t("Parar")} ${cambio.name}`}
          peligro={!cambio.en_pausa}
          onCerrar={() => setCambio(null)}
          onConfirmar={() => cambiar(cambio)}
        >
          {cambio.en_pausa ? (
            <>
              <p>
                {cambio.name} {t("volta a publicar agora.")}{" "}
                {restantes(cambio).length === 0
                  ? t("Hoje não sobra nada dela para sair.")
                  : restantes(cambio).length === 1
                    ? `${t("Hoje ainda sai 1 envio para")} ${maxGrupos(restantes(cambio))} ${maxGrupos(restantes(cambio)) === 1 ? t("grupo") : t("grupos")}:`
                    : `${t("Hoje ainda saem")} ${restantes(cambio).length} ${t("envios para")} ${maxGrupos(restantes(cambio))} ${maxGrupos(restantes(cambio)) === 1 ? t("grupo") : t("grupos")}:`}
              </p>
              {restantes(cambio).length > 0 && (
                <ul className="list-disc pl-5">
                  {restantes(cambio).map((e) => (<li key={e.slotId}>{e.hora} {e.campana}</li>))}
                </ul>
              )}
              <p>{t("Cada envio pede o OK no grupo de aprovação 45 minutos antes.")}{yaNoSalen(cambio).length > 0 ? ` ${t("O que já passou não sai mais:")} ${yaNoSalen(cambio).map((e) => e.hora).join(", ")}.` : ""}</p>
            </>
          ) : (
            <>
              <p>{t("Nada de")} {cambio.name} {t("sai para nenhum grupo até você retomá-la.")}</p>
              {restantes(cambio).length > 0 && (
                <>
                  <p>{t("Hoje deixam de sair:")}</p>
                  <ul className="list-disc pl-5">
                    {restantes(cambio).map((e) => (<li key={e.slotId}>{e.hora} {e.campana}</li>))}
                  </ul>
                </>
              )}
              <p>{t("O que deixar de sair enquanto estiver parada não sai depois.")}</p>
            </>
          )}
          <div className="rounded-md bg-muted p-3 text-muted-foreground">
            <div className="font-medium text-foreground">{t("Depois")}</div>
            <div>{t("A etiqueta muda e diz desde quando e quem foi.")}</div>
            <div>{t("Chega um aviso por WhatsApp no grupo de aprovação das campanhas desta marca.")}</div>
            <div>{t("Fica registrado no Histórico com o seu nome.")}</div>
          </div>
        </Confirmar>
      )}
    </div>
  );
}

function ConectarMarca({ onListo }: { onListo: () => void }) {
  const t = useT();
  const [abierto, setAbierto] = useState(false);
  const [nombre, setNombre] = useState("");
  const [url, setUrl] = useState("");
  const [clave, setClave] = useState("");
  async function conectar() {
    try {
      await api("/api/v1/publicaciones/fuentes", { method: "POST", body: JSON.stringify({ name: nombre, base_url: url, api_key: clave }) });
      toast.success(`${nombre}: ${t("conectada")}.`);
      setNombre(""); setUrl(""); setClave(""); setAbierto(false);
      onListo();
    } catch {
      toast.error(t("Não foi possível salvar. Confira o endereço (https) e a chave."));
    }
  }
  if (!abierto) return <Button variant="outline" onClick={() => setAbierto(true)}>{t("Conectar uma marca")}</Button>;
  return (
    <Card className="max-w-xl space-y-3 p-4">
      <div className="font-medium">{t("Conectar uma marca")}</div>
      <p className="text-sm text-muted-foreground">{t("O site de onde saem listas, preços e peças (somente leitura).")}</p>
      <Input placeholder={t("Nome")} value={nombre} onChange={(e) => setNombre(e.target.value)} />
      <Input placeholder="https://" value={url} onChange={(e) => setUrl(e.target.value)} />
      <Input type="password" placeholder={t("Chave (guardada cifrada, não volta a aparecer)")} value={clave} onChange={(e) => setClave(e.target.value)} />
      <div className="flex gap-2">
        <Button disabled={!nombre || !url || clave.length < 16} onClick={() => void conectar()}>{t("Conectar")}</Button>
        <Button variant="ghost" onClick={() => setAbierto(false)}>{t("Cancelar")}</Button>
      </div>
    </Card>
  );
}
