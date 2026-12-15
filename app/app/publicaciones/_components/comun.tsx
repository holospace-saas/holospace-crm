"use client";

/**
 * Piezas comunes de las pantallas de Publicaciones. La regla de controles (doc de producto 12,
 * decisión 3) vive acá para que todas las pantallas la cumplan igual:
 * - un ESTADO es siempre una `Etiqueta` de color;
 * - CAMBIAR un estado es siempre un botón con verbo y nombre que abre `Confirmar`, que dice la
 *   consecuencia antes de hacerlo;
 * - un interruptor (`Switch`) solo para reglas que se fijan una vez.
 */
import { useState, type ReactNode } from "react";

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useT } from "@/hooks/i18n/useT";

export type Traductor = ReturnType<typeof useT>;
export type Tipo = "price_list_general" | "picks_list" | "product_n";
export type Formato = "text" | "image" | "reel";
export type Horario = { id?: string; weekday: number; local_time: string; product_index: number | null };

export type Campana = {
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
  targets: Array<{ destination_id: string; list_ref: string | null; position: number }>;
};

export type Destino = {
  id: string;
  group_id: string;
  name: string;
  daily_cap: number;
  paused: boolean;
  send_until: string | null;
  group: { subject: string | null; enabled?: boolean } | null;
  campaigns: Array<{ id: string; name: string; paused: boolean; slots: Horario[] }>;
};

export type Marca = {
  id: string;
  name: string;
  base_url: string;
  en_pausa: boolean;
  paused: boolean;
  weekly_pause: boolean;
  resumed_at: string | null;
  estado_desde: string | null;
  estado_quien: string | null;
  estado_por: "persona" | "regla_de_los_lunes" | null;
};

export type EstadoDelEnvio =
  | "programada"
  | "frenada"
  | "pausada"
  | "preparando"
  | "espera_ok"
  | "aprobada"
  | "enviando"
  | "enviada"
  | "rechazada"
  | "no_salio"
  | "sin_grupos";

export type Envio = {
  slotId: string;
  campanaId: string;
  campana: string;
  marcaId: string | null;
  marca: string | null;
  hora: string;
  salida: string;
  grupos: number;
  gruposPausados: number;
  estado: EstadoDelEnvio;
  motivo: string | null;
  pendientes: string[];
  enviadas: number;
  corridas: Array<{ id: string }>;
  primerEnvio: string | null;
  ultimoEnvio: string | null;
};

export type Hoy = { fecha: string; ahora: string; envios: Envio[]; vistas: Record<string, { texto: string | null; pieza_url: string | null; pieza_mime: string | null }> };

export type GrupoLibre = { id: string; subject: string | null };

export const FUSO = "America/Argentina/Buenos_Aires";
export const selector = "h-9 rounded-md border border-input bg-background px-2 text-sm";

export async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const r = await fetch(url, { ...init, headers: { "content-type": "application/json", ...(init?.headers ?? {}) } });
  const j = (await r.json().catch(() => null)) as { data?: T; error?: { code?: string } } | null;
  if (!r.ok) throw new Error(j?.error?.code ?? "erro");
  return j?.data as T;
}

export const hhmm = (v: string) => String(v).slice(0, 5);

/** `HH:MM` de un instante, en hora de Buenos Aires. */
export function horaLocal(iso: string): string {
  return new Intl.DateTimeFormat("es-AR", { timeZone: FUSO, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso));
}

/** «lun 14/12 14:02» en hora de Buenos Aires. */
export function diaYHora(t: Traductor, iso: string): string {
  const d = new Date(iso);
  const partes = new Intl.DateTimeFormat("en-CA", { timeZone: FUSO, year: "numeric", month: "2-digit", day: "2-digit", weekday: "short" }).formatToParts(d);
  const v = (k: string) => partes.find((p) => p.type === k)?.value ?? "";
  const dia = ({ Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 } as Record<string, number>)[v("weekday")] ?? 1;
  return `${nombreDelDia(t, dia).toLowerCase()} ${v("day")}/${v("month")} ${horaLocal(iso)}`;
}

export function nombreDelDia(t: Traductor, n: number): string {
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

export function nombreDelDiaLargo(t: Traductor, n: number): string {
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

export function nombreDelTipo(t: Traductor, tipo: Tipo): string {
  if (tipo === "price_list_general") return t("Lista de preços");
  if (tipo === "picks_list") return t("Selecionados da semana");
  return t("Produto da semana");
}

export function nombreDelFormato(t: Traductor, f: Formato): string {
  if (f === "text") return t("Texto");
  if (f === "image") return t("Post (imagem)");
  return t("Reel (vídeo)");
}

/** Por qué no salió algo, en palabras (los códigos son los del motor). */
export function motivoEnPalabras(t: Traductor, motivo: string | null): string {
  switch (motivo) {
    case "marca_en_pausa": return t("a marca estava parada");
    case "sin_aprobacion_a_tiempo": return t("não foi possível pedir a aprovação a tempo");
    case "rechazada_por_el_aprobador": return t("foi rejeitada no WhatsApp");
    case "rechazada_en_pantalla": return t("foi rejeitada na tela");
    case "tope_diario": return t("o grupo já tinha o máximo do dia");
    case "fora_do_horario_do_grupo": return t("passou do horário limite do grupo");
    case "corrida_vencida": return t("ficou tarde para enviar");
    case "contenido_invalido": return t("o conteúdo do site não servia");
    case "campana_modificada_despues": return t("a campanha foi alterada depois desse horário");
    case "grupos_en_pausa": return t("os grupos estavam pausados");
    case "envio_manual_fallo": return t("o WhatsApp falhou de novo ao enviar à mão");
    case "tres_intentos": return t("o WhatsApp falhou nas 3 tentativas");
    case "sin_confirmar": return t("o WhatsApp não respondeu: pode ter saído, olhe o grupo");
    case "vista_previa_no_enviada": return t("não foi possível enviar a pré-visualização");
    case "no_se_preparo": return t("o sistema não processou este horário");
    case "envio_rechazado": return t("o WhatsApp recusou o envio");
    case "error_al_enviar": return t("o envio falhou");
    case "sin_aprobador": return t("não há quem aprove");
    case "grupo_de_aprobacion_no_disponible": return t("o grupo de aprovação não está disponível");
    case "campana_pausada": return t("a campanha estava pausada");
    default: return t("não foi preparada");
  }
}

export type Tono = "ok" | "espera" | "neutro" | "error";

const VARIANTE: Record<Tono, "success" | "warning" | "neutral" | "error"> = { ok: "success", espera: "warning", neutro: "neutral", error: "error" };

/** El estado, siempre como etiqueta de color. Verde: sale o salió. Ámbar: frenado o espera algo. Gris: programado o terminado sin salir. */
export function Etiqueta({ tono, children }: { tono: Tono; children: ReactNode }) {
  return <Badge variant={VARIANTE[tono]}>{children}</Badge>;
}

export function etiquetaDelEnvio(t: Traductor, e: EstadoDelEnvio): { tono: Tono; texto: string } {
  switch (e) {
    case "enviada": return { tono: "ok", texto: t("Enviada aos grupos") };
    case "aprobada": return { tono: "ok", texto: t("Aprovada") };
    case "enviando": return { tono: "ok", texto: t("Enviando") };
    case "espera_ok": return { tono: "espera", texto: t("Sai se ninguém disser NÃO") };
    case "frenada": return { tono: "espera", texto: t("Parada") };
    case "pausada": return { tono: "espera", texto: t("Pausada") };
    case "preparando": return { tono: "neutro", texto: t("Preparando") };
    case "programada": return { tono: "neutro", texto: t("Programada") };
    case "rechazada": return { tono: "neutro", texto: t("Rejeitada") };
    case "sin_grupos": return { tono: "neutro", texto: t("Sem grupos ativos") };
    default: return { tono: "neutro", texto: t("Não foi publicada") };
  }
}

/**
 * La confirmación de un cambio de estado: título con el verbo y el nombre, la consecuencia, y el
 * mismo verbo en el botón. Mientras guarda, el botón queda ocupado (no hay doble envío).
 */
export function Confirmar({
  abierto,
  titulo,
  children,
  accion,
  peligro,
  onCerrar,
  onConfirmar,
}: {
  abierto: boolean;
  titulo: string;
  children: ReactNode;
  accion: string;
  peligro?: boolean;
  onCerrar: () => void;
  onConfirmar: () => Promise<void>;
}) {
  const t = useT();
  const [ocupado, setOcupado] = useState(false);
  return (
    <AlertDialog open={abierto} onOpenChange={(v) => !v && !ocupado && onCerrar()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{titulo}</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-2 text-sm text-foreground">{children}</div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={ocupado}>{t("Cancelar")}</AlertDialogCancel>
          <Button
            variant={peligro ? "destructive" : "default"}
            disabled={ocupado}
            onClick={async () => {
              setOcupado(true);
              try {
                await onConfirmar();
              } finally {
                setOcupado(false);
              }
            }}
          >
            {accion}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function Pieza({ url, mime }: { url?: string | null; mime?: string | null }) {
  if (!url || !mime) return null;
  if (mime.startsWith("video/")) return <video src={url} controls preload="metadata" className="max-h-80 rounded-md" />;
  return <img src={url} alt="" className="max-h-80 rounded-md" />;
}

/** Título de pantalla con su explicación de una línea y, a la derecha, la acción principal. */
export function Encabezado({ titulo, bajada, children }: { titulo: string; bajada?: string; children?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h2 className="text-lg font-semibold">{titulo}</h2>
        {bajada && <p className="max-w-3xl text-sm text-muted-foreground">{bajada}</p>}
      </div>
      {children && <div className="flex flex-wrap gap-2">{children}</div>}
    </div>
  );
}
