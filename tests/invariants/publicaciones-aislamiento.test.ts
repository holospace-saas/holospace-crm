import { beforeAll, describe, expect, it } from "vitest";

import { countAs, sql } from "./gov-helpers";

/**
 * Prova da migration 9673 (publicações a grupos): cada organização lê só as próprias campanhas,
 * horários, grupos, corridas e aprovadores; a chave do site (`publication_sources`) não é lida
 * pela sessão em hipótese alguma; e a sessão não escreve (a escrita é do servidor, que audita).
 * Identificadores exclusivos desta fixture.
 */
const ORG_A = "c9673000-0000-4000-8000-000000000001";
const ORG_B = "c9673000-0000-4000-8000-000000000002";
const USER_A = "c9673000-1111-4000-8000-000000000001";
const USER_B = "c9673000-1111-4000-8000-000000000002";

const LEGIVEIS = [
  "publication_destinations",
  "publication_campaigns",
  "publication_campaign_slots",
  "publication_campaign_targets",
  "publication_runs",
  "publication_approvers",
] as const;

function semear(org: string, n: string) {
  const id = (k: string) => `c9673000-${k}-4000-8000-00000000000${n}`;
  return `
    insert into channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted)
      values ('${id("2222")}', '${org}', 'pub-9673-${n}', '\\x00'::bytea);
    insert into channel_session_groups (id, organization_id, channel_session_id, group_chat_id, subject, enabled)
      values ('${id("3333")}', '${org}', '${id("2222")}', '1203630000000096${n}3@g.us', 'Grupo ${n}', true);
    insert into publication_sources (id, organization_id, name, base_url, api_key_encrypted, api_key_iv, api_key_tag)
      values ('${id("4444")}', '${org}', 'Sitio ${n}', 'https://sitio-${n}.invariant.test', '\\x00'::bytea, '\\x00'::bytea, '\\x00'::bytea);
    insert into publication_destinations (id, organization_id, channel_session_id, group_id, name)
      values ('${id("5555")}', '${org}', '${id("2222")}', '${id("3333")}', 'Destino ${n}');
    insert into publication_campaigns (id, organization_id, source_id, name, content_type, format)
      values ('${id("6666")}', '${org}', '${id("4444")}', 'Campana ${n}', 'picks_list', 'text');
    insert into publication_campaign_slots (id, organization_id, campaign_id, weekday, local_time)
      values ('${id("7777")}', '${org}', '${id("6666")}', 1, '10:00');
    insert into publication_campaign_targets (organization_id, campaign_id, destination_id)
      values ('${org}', '${id("6666")}', '${id("5555")}');
    insert into publication_runs (organization_id, destination_id, campaign_slot_id, local_date, scheduled_for)
      values ('${org}', '${id("5555")}', '${id("7777")}', '2026-12-14', '2026-12-14T13:00:00Z');
    insert into contacts (id, organization_id, display_name) values ('${id("8888")}', '${org}', 'Aprobador ${n}');
    insert into publication_approvers (organization_id, contact_id) values ('${org}', '${id("8888")}');
  `;
}

beforeAll(() => {
  sql(`
    insert into auth.users(id,email) values
      ('${USER_A}','pub-a@invariant.test'),
      ('${USER_B}','pub-b@invariant.test');
    insert into organizations(id,slug,legal_name,display_name) values
      ('${ORG_A}','pub-9673-a','Publicaciones sintética A','Publicaciones A'),
      ('${ORG_B}','pub-9673-b','Publicaciones sintética B','Publicaciones B');
    insert into user_organizations(user_id,organization_id,role,accepted_at) values
      ('${USER_A}','${ORG_A}','manager',now()),
      ('${USER_B}','${ORG_B}','manager',now());
    ${semear(ORG_A, "1")}
    ${semear(ORG_B, "2")}
  `);
});

describe("publicações a grupos: isolamento entre organizações", () => {
  it.each(LEGIVEIS)("%s: cada organização lê só as próprias linhas (com controle positivo)", (tabela) => {
    expect(countAs(USER_A, `select count(*) from ${tabela} where organization_id='${ORG_A}'`)).toBe(1);
    expect(countAs(USER_A, `select count(*) from ${tabela} where organization_id='${ORG_B}'`)).toBe(0);
    expect(countAs(USER_A, `select count(*) from ${tabela}`)).toBe(1);
    expect(countAs(USER_B, `select count(*) from ${tabela}`)).toBe(1);
  });

  it("a chave do site: a sessão autenticada não lê a tabela nem da própria organização", () => {
    let recusado = false;
    try {
      countAs(USER_A, `select count(*) from publication_sources`);
    } catch (err) {
      recusado = /permission denied/.test(String((err as { stderr?: string }).stderr ?? err));
    }
    expect(recusado).toBe(true);
    // Controle positivo: a linha existe para o servidor.
    expect(sql(`select count(*) from publication_sources where organization_id='${ORG_A}'`).split("\n").at(-1)).toBe("1");
  });

  it("a sessão não escreve em nenhuma das sete tabelas, e anon não lê nenhuma", () => {
    const tabelas = [...LEGIVEIS, "publication_sources"];
    const privilegios = tabelas.flatMap((t) => [
      `has_table_privilege('authenticated','public.${t}','INSERT')`,
      `has_table_privilege('authenticated','public.${t}','UPDATE')`,
      `has_table_privilege('authenticated','public.${t}','DELETE')`,
      `has_table_privilege('anon','public.${t}','SELECT')`,
    ]);
    const out = sql(`select ${privilegios.map((p) => `${p}::text`).join(" || ',' || ")};`);
    expect(out.split("\n").at(-1)).toBe(privilegios.map(() => "false").join(","));
  });
});
