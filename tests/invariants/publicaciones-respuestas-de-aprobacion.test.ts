import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";

import { crearRepo } from "@/lib/publicaciones/repo-supabase";

import { pgComoSupabase } from "../pg-como-supabase";

/**
 * As respostas que aprovam (ou recusam) uma publicação, lidas pelo código de produção
 * (`crearRepo(...).respuestasA`) contra Postgres de verdade, com as mensagens na forma em que o
 * WAHA as grava num grupo. Cada caso é um erro que só apareceu em produção em 10/12/2026:
 *
 *   - o OK sem citar, no grupo de aprovação, não era lido (só a resposta citada);
 *   - o OK escrito no próprio telefone conectado entra como SAÍDA `external_device`, e só se lia entrada;
 *   - a trava "o OK solto vale só para a ÚLTIMA pré-visualização" procurava `source = publicaciones`,
 *     mas a pré-visualização grava `publicaciones_preview`: a trava nunca disparava e um OK aprovava
 *     duas publicações pendentes ao mesmo tempo.
 *
 * Roda em segundos (`pnpm test:db`), antes de qualquer build: é aqui que estes erros têm que aparecer.
 */
const container = process.env.TEST_DB_CONTAINER;
if (!container) {
  throw new Error("TEST_DB_CONTAINER not set — rode via `pnpm test:db` (scripts/test-db.sh)");
}

const PORT = Number(process.env.TEST_DB_PORT ?? 54329);
const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${PORT}/postgres`,
  max: 2,
});
const repo = crearRepo(pgComoSupabase(pool));

const ORG = "c9681000-0000-4000-8000-000000000001";
const SESSAO = "c9681000-1111-4000-8000-000000000001";
const CONTATO = "c9681000-2222-4000-8000-000000000001";
const DESDE = new Date("2026-12-10T00:00:00Z");

let seq = 0;
const uuid = (bloco: string) => `c9681000-${bloco}-4000-8000-${String(++seq).padStart(12, "0")}`;

async function conversa(): Promise<string> {
  const id = uuid("3333");
  await pool.query(
    "insert into conversations (id, organization_id, contact_id, channel_session_id, status, is_group) values ($1,$2,$3,$4,'open',true)",
    [id, ORG, CONTATO, SESSAO],
  );
  return id;
}

interface Msg {
  conv: string;
  em: string;
  direcao: "inbound" | "outbound";
  via: string;
  corpo: string;
  fonte?: string;
  cita?: string;
}

async function msg(m: Msg): Promise<string> {
  const id = uuid("4444");
  await pool.query(
    `insert into messages (id, organization_id, conversation_id, channel_session_id, contact_id, type, direction, status,
                           body, sent_via, metadata, created_at, reply_to_message_id, external_id)
     values ($1,$2,$3,$4,$5,'text',$6,'delivered',$7,$8,$9,$10,$11,$12)`,
    [id, ORG, m.conv, SESSAO, CONTATO, m.direcao, m.corpo, m.via, m.fonte ? { source: m.fonte } : {}, m.em, m.cita ?? null, id],
  );
  return id;
}

const previa = (conv: string, em: string) =>
  msg({ conv, em, direcao: "outbound", via: "automation", corpo: "PUBLICACIÓN PARA APROBAR: ...", fonte: "publicaciones_preview" });

beforeAll(async () => {
  await pool.query(
    "insert into organizations (id, slug, legal_name, display_name) values ($1,'pub-9681','Pub 9681','Pub 9681') on conflict (id) do nothing",
    [ORG],
  );
  await pool.query(
    "insert into channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted) values ($1,$2,'pub-9681','\\x00'::bytea)",
    [SESSAO, ORG],
  );
  await pool.query("insert into contacts (id, organization_id, display_name) values ($1,$2,'Grupo de aprovação')", [CONTATO, ORG]);
});

afterAll(async () => {
  await pool.query("delete from organizations where id = $1", [ORG]);
  await pool.end();
});

describe("respostas a uma pré-visualização de publicação (Postgres real)", () => {
  it("o OK sem citar, de outro participante, depois da pré-visualização, vale", async () => {
    const c = await conversa();
    const p = await previa(c, "2026-12-10T18:15:00Z");
    await msg({ conv: c, em: "2026-12-10T18:16:00Z", direcao: "inbound", via: "external_device", corpo: "Ok" });
    expect(await repo.respuestasA(c, p, DESDE)).toEqual(["Ok"]);
  });

  it("o OK escrito no telefone conectado (saída external_device) vale", async () => {
    const c = await conversa();
    const p = await previa(c, "2026-12-10T18:15:00Z");
    await msg({ conv: c, em: "2026-12-10T18:16:04Z", direcao: "outbound", via: "external_device", corpo: "Ok" });
    expect(await repo.respuestasA(c, p, DESDE)).toEqual(["Ok"]);
  });

  it("o que o próprio sistema manda (automation) não conta, nem o que veio antes da pré-visualização", async () => {
    const c = await conversa();
    await msg({ conv: c, em: "2026-12-10T18:00:00Z", direcao: "inbound", via: "external_device", corpo: "ok" });
    const p = await previa(c, "2026-12-10T18:15:00Z");
    await msg({ conv: c, em: "2026-12-10T18:16:00Z", direcao: "outbound", via: "automation", corpo: "ok" });
    expect(await repo.respuestasA(c, p, DESDE)).toEqual([]);
  });

  it("com uma pré-visualização mais nova no grupo, o OK solto vale só para ela; a citada continua valendo", async () => {
    const c = await conversa();
    const antiga = await previa(c, "2026-12-10T14:15:00Z");
    const nova = await previa(c, "2026-12-10T15:15:00Z");
    await msg({ conv: c, em: "2026-12-10T15:20:00Z", direcao: "outbound", via: "external_device", corpo: "Ok" });
    expect(await repo.respuestasA(c, antiga, DESDE)).toEqual([]);
    expect(await repo.respuestasA(c, nova, DESDE)).toEqual(["Ok"]);

    await msg({ conv: c, em: "2026-12-10T15:21:00Z", direcao: "inbound", via: "external_device", corpo: "No", cita: antiga });
    expect(await repo.respuestasA(c, antiga, DESDE)).toEqual(["No"]);
    // O "No" cita a ANTIGA: chegou depois da nova, mas não é resposta a ela.
    expect(await repo.respuestasA(c, nova, DESDE)).toEqual(["Ok"]);
  });

  it("a resposta citada vale mesmo vinda antes de outras mensagens, em ordem de chegada", async () => {
    const c = await conversa();
    const p = await previa(c, "2026-12-10T09:15:00Z");
    await msg({ conv: c, em: "2026-12-10T09:16:00Z", direcao: "inbound", via: "external_device", corpo: "dale", cita: p });
    await msg({ conv: c, em: "2026-12-10T09:17:00Z", direcao: "inbound", via: "external_device", corpo: "gracias" });
    expect(await repo.respuestasA(c, p, DESDE)).toEqual(["dale", "gracias"]);
  });
});
