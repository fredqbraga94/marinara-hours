// Release check for renaming the unit Paddington to Palm Beach, on a
// production-like database, with the production server (baseline-v73) still
// working before and after.
// Synthetic data only: this repository is public.
// Run: node tests/integration/unit-palm-beach.mjs
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { resolve } from "node:path";
import { startProdLikeDb, root } from "./pgenv.mjs";
import { loadHandler, useDatabase, call, newDeviceSecret } from "./edge-loader.mjs";
import { ID, PIN, reseed } from "./seed.mjs";

const NEW = "20261119000000_unit_palm_beach.sql";
const MIG = `supabase/migrations/${NEW}`;
const DOWN = "supabase/rollback/20261119000000_unit_palm_beach.down.sql";
const NEW_SERVER = resolve(root, "supabase/functions/marinara-api-v2/Index.ts");
const PROD_SERVER = resolve(root, "tests/edge/baseline-v73.ts");

let failures = 0;
const log = (...a) => console.log(...a);
async function check(name, fn) {
  try { const note = await fn(); log(`  ✔ ${name}${note ? `\n      ${note}` : ""}`); }
  catch (e) {
    failures++;
    if (process.env.GITHUB_ACTIONS) console.log(`::error title=${name.replace(/[:,\n]/g, " ")}::${String(e?.stack || e).replace(/\r?\n/g, " | ").slice(0, 900)}`);
    log(`  ✖ ${name}\n      ${String(e?.stack || e).split("\n").slice(0, 8).join("\n      ")}`);
  }
}
const realConsole = { ...console };
async function quiet(fn) {
  for (const k of ["log", "info", "warn", "error", "debug"]) console[k] = () => {};
  try { return await fn(); } finally { Object.assign(console, realConsole); }
}

const db = await startProdLikeDb();
const one = async (sql) => (await db.admin.query(sql)).rows[0]?.[0];
try {
  for (const f of readdirSync(resolve(root, "supabase/migrations")).filter((f) => f >= "20261013010000" && f < NEW).sort()) db.mustFile(`supabase/migrations/${f}`);
  await reseed(db);
  useDatabase(db.svc);
  const vNew = await quiet(() => loadHandler(NEW_SERVER));
  const vProd = await quiet(() => loadHandler(PROD_SERVER));
  const dev = Object.fromEntries([1, 2, 3, 4, 5].map((n) => [n, newDeviceSecret()]));
  const login = async (h, n) => {
    const r = await quiet(() => call(h, { action: "login", pin: PIN[ID(n)], device: dev[n] }));
    assert.equal(r.status, 200, `login ${n}: ${JSON.stringify(r.body)}`);
    return r.body.session.token;
  };
  const api = (h, n, token, body) => quiet(() => call(h, { ...body, token, device: dev[n] }));
  const gm = await login(vNew, 1), km = await login(vNew, 2), fm = await login(vNew, 3);
  const units = async (h, n, tok) => (await api(h, n, tok, { action: "manager_units" })).body.data;
  const names = (u) => u.units.map((x) => x.location);

  await check("before: Paddington is a unit; things stored there", async () => {
    assert.deepEqual(names(await units(vNew, 1, gm)), ["Hawthorne", "Paddington", "Clayfield"]);
    assert.equal((await api(vNew, 1, gm, { action: "manager_staff_move_unit", staff_id: ID(6), location: "Paddington" })).status, 200);
    assert.equal((await api(vNew, 1, gm, { action: "manager_unit_set", location: "Paddington" })).status, 200);
    // As on the live databases: a check on the staff's unit.
    await db.admin.query(`alter table public.staff drop constraint if exists staff_location_check`);
    await db.admin.query(`alter table public.staff add constraint staff_location_check check (location = any (array['Hawthorne', 'Paddington', 'Clayfield']))`);
    await db.admin.query(`insert into public.auth_devices (label, management_location) select 'Synthetic tablet', 'Paddington' where exists (select 1 from information_schema.columns where table_name = 'auth_devices' and column_name = 'label')`).catch(() => {});
  });
  await check("migration applies and runs twice; everything in Paddington is now in Palm Beach", async () => {
    let r = db.psqlFile(MIG); assert.ok(r.ok, r.stderr);
    r = db.psqlFile(MIG); assert.ok(r.ok, r.stderr);
    assert.equal(await one(`select location from public.staff where id = '${ID(6)}'`), "Palm Beach");
    assert.equal(await one(`select location from public.manager_unit_view where staff_id = '${ID(1)}'`), "Palm Beach");
    const left = [];
    for (const [table_name] of (await db.admin.query(`select c.table_name from information_schema.columns c join information_schema.tables t on t.table_schema = c.table_schema and t.table_name = c.table_name and t.table_type = 'BASE TABLE' where c.table_schema = 'public' and c.column_name = 'location'`)).rows) {
      if (await one(`select count(*) from public.${table_name} where location = 'Paddington'`) !== "0") left.push(table_name);
    }
    assert.deepEqual(left, [], "nothing left under Paddington");
    assert.equal(await one(`select count(*) from public.auth_devices where management_location = 'Paddington'`), "0");
    assert.match(await one(`select pg_get_constraintdef(oid) from pg_constraint where conname = 'staff_location_check'`), /'Palm Beach'/);
    assert.equal(await one(`select count(*) from pg_constraint where contype = 'c' and pg_get_constraintdef(oid) like '%Paddington%'`), "0");
  });
  await check("the Administrator sees Palm Beach, is still looking at it, and can switch to it; Paddington is refused", async () => {
    const u = await units(vNew, 1, gm);
    assert.deepEqual(names(u), ["Hawthorne", "Palm Beach", "Clayfield"]);
    assert.equal(u.current, "Palm Beach");
    assert.ok((await api(vNew, 1, gm, { action: "manager_unit_set", location: "Paddington" })).status >= 400);
    assert.equal((await api(vNew, 1, gm, { action: "manager_unit_set", location: "Hawthorne" })).status, 200);
    assert.equal((await api(vNew, 1, gm, { action: "manager_unit_set", location: "Palm Beach" })).status, 200);
    const t = await api(vNew, 1, gm, { action: "manager_team" });
    assert.ok(t.body.data.team.some((p) => p.id === ID(6)), "the person moved there is in Palm Beach's team");
  });
  await check("moving people: to Palm Beach works, to Paddington is refused; production server works too", async () => {
    assert.equal((await api(vNew, 1, gm, { action: "manager_staff_move_unit", staff_id: ID(6), location: "Hawthorne" })).status, 200);
    assert.equal((await api(vNew, 1, gm, { action: "manager_unit_set", location: "Hawthorne" })).status, 200);
    assert.ok((await api(vNew, 1, gm, { action: "manager_staff_move_unit", staff_id: ID(6), location: "Paddington" })).status >= 400);
    assert.equal((await api(vNew, 1, gm, { action: "manager_staff_move_unit", staff_id: ID(6), location: "Palm Beach" })).status, 200);
    const p = await login(vProd, 1);
    assert.deepEqual(names(await units(vProd, 1, p)), ["Hawthorne", "Palm Beach", "Clayfield"]);
    assert.equal((await api(vProd, 1, p, { action: "manager_unit_set", location: "Palm Beach" })).status, 200);
    assert.equal((await api(vProd, 1, p, { action: "manager_unit_set", location: "Hawthorne" })).status, 200);
  });
  await check("rollback: back to Paddington", async () => {
    const r = db.psqlFile(DOWN); assert.ok(r.ok, r.stderr);
    assert.equal(await one(`select location from public.staff where id = '${ID(6)}'`), "Paddington");
    assert.deepEqual(names(await units(vNew, 1, gm)), ["Hawthorne", "Paddington", "Clayfield"]);
  });
} finally {
  db.stop();
}
log(failures ? `\n${failures} CHECK(S) FAILED` : "\nALL PALM BEACH CHECKS PASSED");
process.exit(failures ? 1 : 0);
