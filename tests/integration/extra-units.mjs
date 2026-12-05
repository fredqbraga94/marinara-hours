// Release check for extra units of Kitchen and Floor Managers (the Administrator
// lets a manager also work in another unit), on a production-like database,
// with the production server (baseline-v73) still working before and after.
// Synthetic data only: this repository is public.
// Run: node tests/integration/extra-units.mjs
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { resolve } from "node:path";
import { startProdLikeDb, root } from "./pgenv.mjs";
import { loadHandler, useDatabase, call, newDeviceSecret } from "./edge-loader.mjs";
import { ID, PIN, reseed } from "./seed.mjs";

const NEW = "20261120000000_manager_extra_units.sql";
const MIG = `supabase/migrations/${NEW}`;
const DOWN = "supabase/rollback/20261120000000_manager_extra_units.down.sql";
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
  const units = async (n, tok) => api(vNew, n, tok, { action: "manager_units" });
  const setUnit = (n, tok, location) => api(vNew, n, tok, { action: "manager_unit_set", location });
  const extra = (n, tok, staff_id, locations) => api(vNew, n, tok, { action: "manager_extra_units_set", staff_id, locations });
  const team = async (n, tok) => (await api(vNew, n, tok, { action: "manager_team" })).body.data;

  await check("before the migration: a Floor Manager has one unit; nothing can be given", async () => {
    assert.equal((await units(3, fm)).status, 403);
    assert.ok((await extra(1, gm, ID(3), ["Clayfield"])).status >= 400);
  });
  await check("migration applies, runs twice, closed to the public keys; production server keeps working", async () => {
    let r = db.psqlFile(MIG); assert.ok(r.ok, r.stderr);
    r = db.psqlFile(MIG); assert.ok(r.ok, r.stderr);
    for (const role of ["anon", "authenticated"]) {
      assert.equal(await one(`select has_table_privilege('${role}', 'public.manager_unit_access', 'select')`), "f");
      assert.equal(await one(`select has_function_privilege('${role}', 'public.mh_manager_extra_units_set(uuid,uuid,jsonb)', 'execute')`), "f");
    }
    const p = await login(vProd, 1);
    for (const action of ["manager_team", "manager_units", "manager_dashboard"]) assert.equal((await api(vProd, 1, p, { action })).status, 200, action);
    const pf = await login(vProd, 3);
    assert.equal((await api(vProd, 3, pf, { action: "manager_team" })).status, 200);
  });
  await check("nothing changes without extra units: the Floor Manager sees only Hawthorne and cannot switch", async () => {
    const u = await units(3, fm);
    assert.equal(u.status, 200);
    assert.deepEqual(u.body.data.units.map((x) => x.location), ["Hawthorne"]);
    assert.equal((await setUnit(3, fm, "Clayfield")).status, 403);
    assert.equal((await team(3, fm)).manager.location, "Hawthorne");
  });
  await check("only the Administrator gives units; only to Kitchen/Floor Managers; not their own unit or unknown ones", async () => {
    assert.equal((await extra(3, fm, ID(3), ["Clayfield"])).status, 403);
    assert.equal((await extra(2, km, ID(3), ["Clayfield"])).status, 403);
    assert.equal((await extra(1, gm, ID(4), ["Clayfield"])).status, 400, "staff");
    assert.equal((await extra(1, gm, ID(1), ["Clayfield"])).status, 400, "the Administrator");
    assert.equal((await extra(1, gm, ID(3), ["Hawthorne"])).status, 400, "own unit");
    assert.equal((await extra(1, gm, ID(3), ["Sydney"])).status, 400);
    assert.equal((await extra(1, gm, ID(3), "Clayfield")).status, 400);
    const l = await api(vNew, 1, gm, { action: "manager_extra_units" });
    assert.equal(l.status, 200);
    assert.deepEqual(l.body.data.managers.map((m) => [m.staff_id, m.locations]).sort(), [[ID(2), []], [ID(3), []]].sort());
    assert.equal((await api(vNew, 3, fm, { action: "manager_extra_units" })).status, 403);
  });
  await check("Floor Manager given Clayfield: switches there and manages Clayfield's Floor only; Kitchen Manager still can't", async () => {
    // A Floor person in Clayfield.
    assert.equal((await api(vNew, 1, gm, { action: "manager_staff_move_unit", staff_id: ID(10), location: "Clayfield" })).status, 200);
    const r = await extra(1, gm, ID(3), ["Clayfield"]);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.data.locations, ["Clayfield"]);
    assert.deepEqual((await units(3, fm)).body.data.units.map((x) => x.location), ["Hawthorne", "Clayfield"]);
    assert.equal((await setUnit(3, fm, "Palm Beach")).status, 403, "not given");
    assert.equal((await setUnit(3, fm, "Clayfield")).status, 200);
    const t = await team(3, fm);
    assert.equal(t.manager.location, "Clayfield");
    const ids = t.team.map((p) => p.id);
    assert.ok(ids.includes(ID(10)), "Clayfield's Floor person");
    assert.ok(!ids.includes(ID(6)), "not Hawthorne's");
    assert.equal(await one(`select location from public.staff where id = '${ID(3)}'`), "Hawthorne", "still from Hawthorne");
    assert.equal((await setUnit(2, km, "Clayfield")).status, 403);
    assert.equal((await team(2, km)).manager.location, "Hawthorne");
    const back = await setUnit(3, fm, "Hawthorne");
    assert.equal(back.status, 200);
    assert.equal((await team(3, fm)).manager.location, "Hawthorne");
  });
  await check("units taken away while looking at one: back home", async () => {
    assert.equal((await setUnit(3, fm, "Clayfield")).status, 200);
    assert.equal((await extra(1, gm, ID(3), [])).status, 200);
    assert.equal((await team(3, fm)).manager.location, "Hawthorne");
    assert.equal(await one(`select count(*) from public.manager_unit_view where staff_id = '${ID(3)}'`), "0");
    assert.equal(await one(`select count(*) from public.staff_audit where action = 'manager_extra_units_set'`), "2");
  });
  await check("rollback: only the Administrator switches again; both servers work", async () => {
    assert.equal((await extra(1, gm, ID(3), ["Clayfield"])).status, 200);
    assert.equal((await setUnit(3, fm, "Clayfield")).status, 200);
    const r = db.psqlFile(DOWN); assert.ok(r.ok, r.stderr);
    assert.equal(await one(`select to_regclass('public.manager_unit_access') is null`), "t");
    assert.equal((await team(3, fm)).manager.location, "Hawthorne");
    assert.equal((await units(3, fm)).status, 403);
    assert.equal((await units(1, gm)).status, 200);
    const p = await login(vProd, 1);
    assert.equal((await api(vProd, 1, p, { action: "manager_team" })).status, 200);
  });
} finally {
  db.stop();
}
log(failures ? `\n${failures} CHECK(S) FAILED` : "\nALL EXTRA UNIT CHECKS PASSED");
process.exit(failures ? 1 : 0);
