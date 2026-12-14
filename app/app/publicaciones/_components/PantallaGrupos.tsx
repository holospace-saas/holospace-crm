"use client";

/**
 * GRUPOS: los grupos de WhatsApp que reciben. Qué reciben y cuándo se define en cada campaña,
 * no acá: esta pantalla no muestra horarios.
 */
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useT } from "@/hooks/i18n/useT";

import { api, Encabezado, Etiqueta, hhmm, type Campana, type Destino, type GrupoLibre, type Marca } from "./comun";

export function PantallaGrupos() {
  const t = useT();
  const [destinos, setDestinos] = useState<Destino[] | null>(null);
  const [campanas, setCampanas] = useState<Campana[]>([]);
  const [marcas, setMarcas] = useState<Marca[]>([]);
  const [libres, setLibres] = useState<GrupoLibre[]>([]);
  const [agregando, setAgregando] = useState(false);
  const [erro, setErro] = useState(false);

  const cargar = useCallback(async () => {
    try {
      const [d, c, m, l] = await Promise.all([
        api<Destino[]>("/api/v1/publicaciones/destinos"),
        api<Campana[]>("/api/v1/publicaciones/campanas"),
        api<Marca[]>("/api/v1/publicaciones/fuentes"),
        api<GrupoLibre[]>("/api/v1/publicaciones/grupos"),
      ]);
      setDestinos(d);
      setCampanas(c);
      setMarcas(m);
      setLibres(l);
    } catch {
      setErro(true);
    }
  }, []);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  async function agregar(g: GrupoLibre) {
    try {
      await api("/api/v1/publicaciones/destinos", { method: "POST", body: JSON.stringify({ group_id: g.id, name: g.subject ?? "Grupo" }) });
      toast.success(`${g.subject ?? ""}: ${t("adicionado. Agora inclua-o nas campanhas que devem chegar a ele.")}`);
      await cargar();
    } catch {
      toast.error(t("Não foi possível salvar."));
    }
  }

  if (erro) return <p className="text-sm text-destructive">{t("Não foi possível carregar as publicações.")}</p>;
  if (!destinos) return <p className="text-sm text-muted-foreground">{t("Carregando…")}</p>;

  const marcasDe = (d: Destino) =>
    [...new Set(campanas.filter((c) => c.targets.some((x) => x.destination_id === d.id)).map((c) => marcas.find((m) => m.id === c.source_id)?.name).filter((x): x is string => !!x))].join(", ");

  return (
    <div className="space-y-4">
      <Encabezado titulo={t("Grupos")} bajada={t("Os grupos de WhatsApp que recebem. O que recebem e quando se define em cada campanha, não aqui.")}>
        <Button onClick={() => setAgregando(!agregando)}>{t("Adicionar grupo")}</Button>
      </Encabezado>

      {agregando && (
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

      {destinos.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("Ainda não há grupos.")}</p>
      ) : (
        <Card className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-muted-foreground">
              <tr className="border-b">
                <th className="p-3 font-medium">{t("Grupo")}</th>
                <th className="p-3 font-medium">{t("Máximo por dia")}</th>
                <th className="p-3 font-medium">{t("Nada depois das")}</th>
                <th className="p-3 font-medium">{t("Marcas")}</th>
                <th className="p-3 font-medium">{t("Estado")}</th>
                <th className="p-3" />
              </tr>
            </thead>
            <tbody>
              {destinos.map((d) => (
                <tr key={d.id} className="border-b last:border-0">
                  <td className="p-3 font-medium">{d.name}</td>
                  <td className="p-3">{d.daily_cap}</td>
                  <td className="p-3">{d.send_until ? hhmm(d.send_until) : t("Sem limite")}</td>
                  <td className="p-3">{marcasDe(d) || "-"}</td>
                  <td className="p-3"><Etiqueta tono={d.paused ? "espera" : "ok"}>{d.paused ? t("Pausado") : t("Ativo")}</Etiqueta></td>
                  <td className="p-3 text-right">
                    <Button asChild size="sm" variant="outline">
                      <Link href={`/app/publicaciones/grupos/${d.id}`}>{t("Editar")}</Link>
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
    </div>
  );
}
