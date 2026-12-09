import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";
import {
  seedGov,
  GOV_ORG as org,
  GOV_AGENT_A as agente,
  GOV_MANAGER as manager,
  GOV_SESSION as sessao,
} from "./gov-helpers";

/**
 * PUBLICAÇÕES A GRUPOS (migration 9673): isolamento entre organizações e escrita só pelo
 * service role.
 *
 * Provas:
 *  1. Controle positivo: quem é da organização LÊ o que é dela (sem isto, o jeito trivial de
 *     deixar o teste verde seria quebrar a leitura inteira).
 *  2. Isolamento: zero linhas da outra organização, em cada tabela.
 *  3. `publication_sources` guarda a chave do site: nenhum papel de cliente a lê.
 *  4. Escrita pelo cliente é recusada em todas as tabelas, até para o manager.
 *  5. As regras do banco: produto N exige o número, e a corrida é única por (slot, dia).
 */

const pool = new Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT}/postgres`,
});
const q = (t: string, a: unknown[] = []) => pool.query(t, a);
async function comoUsuario(user: string, text: string, args: unknown[] = []) {
  const c = await pool.connect();
  try {
    await c.query("begin");
    await c.query("set local role authenticated");
    await c.query("select set_config('request.jwt.claims',$1,true)", [JSON.stringify({ sub: user, aal: "aal1" })]);
    const r = await c.query(text, args);
    await c.query("commit");
    return r;
  } catch (e) {
    await c.query("rollback");
    throw e;
  } finally {
    c.release();
  }
}

const OUTRA_ORG = "eeeeeeee-0000-4000-8000-000000000001";
const OUTRA_SESSAO = "eeeeeeee-0000-4000-8000-000000000002";
const GRUPO_PROPRIO = "120363000000000501@g.us";
const GRUPO_DA_OUTRA = "120363000000000502@g.us";

const TABELAS_LEGIVEIS = [
  "publication_destinations",
  "publication_slots",
  "publication_runs",
  "publication_approvers",
] as const;
const TODAS = [...TABELAS_LEGIVEIS, "publication_sources"] as const;

async function semear(orgId: string, sessionId: string, groupChatId: string, contatoId: string, url: string) {
  const g = await q(
    `insert into channel_session_groups(organization_id,channel_session_id,group_chat_id,subject)
     values($1,$2,$3,'Grupo de publicação') on conflict (organization_id, channel_session_id, group_chat_id)
     do update set subject = excluded.subject returning id`,
    [orgId, sessionId, groupChatId],
  );
  const src = await q(
    `insert into publication_sources(organization_id,name,base_url,api_key_encrypted,api_key_iv,api_key_tag)
     values($1,'Sitio',$2,decode('00','hex'),decode('00','hex'),decode('00','hex')) on conflict (organization_id, base_url)
     do update set name = excluded.name returning id`,
    [orgId, url],
  );
  const dest = await q(
    `insert into publication_destinations(organization_id,channel_session_id,group_id,source_id,name)
     values($1,$2,$3,$4,'Destino') on conflict (organization_id, group_id)
     do update set name = excluded.name returning id`,
    [orgId, sessionId, g.rows[0].id, src.rows[0].id],
  );
  const slot = await q(
    `insert into publication_slots(organization_id,destination_id,weekday,local_time,content_type)
     values($1,$2,1,'10:00','price_list_general') on conflict (destination_id, weekday, local_time)
     do update set enabled = true returning id`,
    [orgId, dest.rows[0].id],
  );
  await q(
    `insert into publication_runs(organization_id,destination_id,slot_id,local_date,scheduled_for)
     values($1,$2,$3,'2026-12-14','2026-12-14T13:00:00Z') on conflict (slot_id, local_date) do nothing`,
    [orgId, dest.rows[0].id, slot.rows[0].id],
  );
  await q(
    `insert into publication_approvers(organization_id,destination_id,contact_id)
     values($1,$2,$3) on conflict (destination_id, contact_id) do nothing`,
    [orgId, dest.rows[0].id, contatoId],
  );
  return { destino: dest.rows[0].id as string, slot: slot.rows[0].id as string };
}

let proprio: { destino: string; slot: string };

beforeAll(async () => {
  await seedGov();
  await q(
    "insert into organizations(id,legal_name,display_name,slug) values($1,'Outra','Outra','outra-publicaciones') on conflict do nothing",
    [OUTRA_ORG],
  );
  await q(
    "insert into channel_sessions(id,organization_id,waha_session_name,status,webhook_secret_encrypted) values($1,$2,'outra-publicaciones-session','WORKING',decode('00','hex')) on conflict do nothing",
    [OUTRA_SESSAO, OUTRA_ORG],
  );
  const contatoProprio = (await q("select id from contacts where organization_id=$1 limit 1", [org])).rows[0].id as string;
  await q(
    "insert into contacts(id,organization_id,display_name,kind) values('eeeeeeee-0000-4000-8000-000000000003',$1,'Aprovador da outra','person') on conflict do nothing",
    [OUTRA_ORG],
  );
  proprio = await semear(org, sessao, GRUPO_PROPRIO, contatoProprio, "https://proprio.example.com");
  await semear(OUTRA_ORG, OUTRA_SESSAO, GRUPO_DA_OUTRA, "eeeeeeee-0000-4000-8000-000000000003", "https://outra.example.com");
});
afterAll(() => pool.end());

describe("publicações a grupos: leitura e isolamento", () => {
  for (const tabela of TABELAS_LEGIVEIS) {
    it(`${tabela}: o agente lê o que é da própria organização`, async () => {
      const r = await comoUsuario(agente, `select count(*)::int n from ${tabela} where organization_id=$1`, [org]);
      expect(r.rows[0].n).toBeGreaterThan(0);
    });
    it(`${tabela}: não vê nada da outra organização`, async () => {
      const r = await comoUsuario(agente, `select count(*)::int n from ${tabela} where organization_id=$1`, [OUTRA_ORG]);
      expect(r.rows[0].n).toBe(0);
    });
  }

  it("publication_sources (chave do site) não é legível por nenhum papel de cliente", async () => {
    await expect(comoUsuario(manager, "select count(*) from publication_sources")).rejects.toThrow(/permission denied/i);
  });
});

describe("publicações a grupos: escrita só pelo service role", () => {
  for (const tabela of TODAS) {
    it(`${tabela}: o manager não escreve`, async () => {
      await expect(
        comoUsuario(manager, `delete from ${tabela} where organization_id=$1`, [org]),
      ).rejects.toThrow(/permission denied/i);
    });
  }
});

describe("publicações a grupos: regras do banco", () => {
  it("produto N exige o número, e os outros tipos não o têm", async () => {
    await expect(
      q(
        `insert into publication_slots(organization_id,destination_id,weekday,local_time,content_type)
         values($1,$2,2,'12:00','product_n')`,
        [org, proprio.destino],
      ),
    ).rejects.toThrow(/publication_slots_tipo_e_numero_check/);
    await expect(
      q(
        `insert into publication_slots(organization_id,destination_id,weekday,local_time,content_type,product_index)
         values($1,$2,2,'12:00','picks_list',3)`,
        [org, proprio.destino],
      ),
    ).rejects.toThrow(/publication_slots_tipo_e_numero_check/);
    const ok = await q(
      `insert into publication_slots(organization_id,destination_id,weekday,local_time,content_type,product_index)
       values($1,$2,2,'12:00','product_n',3) returning id`,
      [org, proprio.destino],
    );
    expect(ok.rows).toHaveLength(1);
  });

  it("a corrida é única por (slot, data local): o preparo repetido não duplica", async () => {
    await expect(
      q(
        `insert into publication_runs(organization_id,destination_id,slot_id,local_date,scheduled_for)
         values($1,$2,$3,'2026-12-14','2026-12-14T13:00:00Z')`,
        [org, proprio.destino, proprio.slot],
      ),
    ).rejects.toThrow(/duplicate key|unique/i);
  });

  it("o estado da corrida fica no vocabulário e a URL da fonte tem de ser https", async () => {
    await expect(q("update publication_runs set state='qualquer' where organization_id=$1", [org])).rejects.toThrow(/check/i);
    await expect(
      q("insert into publication_sources(organization_id,name,base_url,api_key_encrypted,api_key_iv,api_key_tag) values($1,'x','http://inseguro.example.com',decode('00','hex'),decode('00','hex'),decode('00','hex'))", [org]),
    ).rejects.toThrow(/check/i);
  });
});
