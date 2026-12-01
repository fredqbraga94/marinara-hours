// Release check for the Administrator moving a person to another unit
// (Team → Edit → Unit), on a production-like database, with the production
// server (baseline-v72) still working before and after.
// Synthetic data only: this repository is public.
// Run: node tests/integration/move-unit.mjs
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { resolve } from "node:path";
import { startProdLikeDb, root } from "./pgenv.mjs";
import { loadHandler, useDatabase, call, newDeviceSecret } from "./edge-loader.mjs";
import { ID, PIN, reseed } from "./seed.mjs";

const NEW = "20261118000000_staff_move_unit.sql";
const MIG = `supabase/migrations/${NEW}`;
const DOWN = "supabase/rollback/20261118000000_staff_move_unit.down.sql";
const NEW_SERVER = resolve(root, "supabase/functions/marinara-api-v2/Index.ts");
const PROD_SERVER = resolve(root, "tests/edge/baseline-v72.ts");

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
  const move = (n, tok, staff_id, location) => api(vNew, n, tok, { action: "manager_staff_move_unit", staff_id, location });
  const locOf = (n) => one(`select location from public.staff where id = '${ID(n)}'`);
  const teamIds = async (n, tok) => (await api(vNew, n, tok, { action: "manager_team" })).body.data.team.map((p) => p.id);

  await check("before the migration: no move; nothing changes", async () => {
    const r = await move(1, gm, ID(2), "Clayfield");
    assert.ok(r.status >= 400, JSON.stringify(r.body));
    assert.equal(await locOf(2), "Hawthorne");
  });
  await check("migration applies, runs twice, closed to the public keys; production server keeps working", async () => {
    let r = db.psqlFile(MIG); assert.ok(r.ok, r.stderr);
    r = db.psqlFile(MIG); assert.ok(r.ok, r.stderr);
    for (const role of ["anon", "authenticated"]) {
      assert.equal(await one(`select has_function_privilege('${role}', 'public.mh_staff_move_unit(uuid,uuid,text)', 'execute')`), "f");
    }
    const p = await login(vProd, 1);
    for (const action of ["manager_team", "manager_units", "manager_dashboard"]) assert.equal((await api(vProd, 1, p, { action })).status, 200, action);
  });
  await check("only the Administrator moves people; the Administrator and unknown units are refused", async () => {
    assert.equal((await move(2, km, ID(4), "Clayfield")).status, 403);
    assert.equal((await move(3, fm, ID(6), "Clayfield")).status, 403);
    assert.equal((await move(1, gm, ID(1), "Clayfield")).status, 400, "not yourself");
    assert.equal((await move(1, gm, ID(4), "Sydney")).status, 400);
    assert.equal((await move(1, gm, ID(4), "Hawthorne")).status, 400, "already there");
    assert.equal((await move(1, gm, "not-an-id", "Clayfield")).status, 404);
    assert.equal(await locOf(4), "Hawthorne");
  });
  await check("someone clocked in can't be moved", async () => {
    const had = await one(`select count(*) from public.shifts where staff_id = '${ID(5)}' and clock_out is null`);
    if (had === "0") await db.admin.query(`insert into public.shifts (staff_id, clock_in, status) values ('${ID(5)}', now() - interval '1 hour', 'working')`);
    const r = await move(1, gm, ID(5), "Clayfield");
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.equal(await locOf(5), "Hawthorne");
    if (had === "0") await db.admin.query(`delete from public.shifts where staff_id = '${ID(5)}' and clock_out is null`);
  });
  await check("Kitchen Manager moved to Clayfield: signed out, then sees only Clayfield; Hawthorne no longer lists them", async () => {
    const r = await move(1, gm, ID(2), "Clayfield");
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.data, { staff_id: ID(2), name: "Test Kitchen Manager", from: "Hawthorne", location: "Clayfield" });
    assert.equal(await locOf(2), "Clayfield");
    assert.ok((await api(vNew, 2, km, { action: "manager_team" })).status >= 400, "old session signed out");
    assert.equal(await one(`select count(*) from public.staff_audit where action = 'manager_staff_move_unit' and staff_id = '${ID(2)}'`), "1");
    assert.ok(!(await teamIds(1, gm)).includes(ID(2)), "not in Hawthorne's team");
    const km2 = await login(vNew, 2);
    const t = await api(vNew, 2, km2, { action: "manager_team" });
    assert.equal(t.status, 200);
    assert.equal(t.body.data.manager.location, "Clayfield");
    assert.ok(!t.body.data.team.some((p) => p.id === ID(4)), "Hawthorne staff not shown");
    assert.equal((await move(1, gm, ID(2), "Paddington")).status, 404, "not in the unit the Administrator is looking at");
  });
  await check("the Administrator looking at Clayfield moves them back", async () => {
    assert.equal((await api(vNew, 1, gm, { action: "manager_unit_set", location: "Clayfield" })).status, 200);
    assert.equal((await move(1, gm, ID(2), "Hawthorne")).status, 200);
    assert.equal(await locOf(2), "Hawthorne");
    assert.equal((await api(vNew, 1, gm, { action: "manager_unit_set", location: "Hawthorne" })).status, 200);
  });
  await check("rollback removes it; both servers still work", async () => {
    const r = db.psqlFile(DOWN); assert.ok(r.ok, r.stderr);
    assert.equal(await one(`select to_regprocedure('public.mh_staff_move_unit(uuid,uuid,text)') is null`), "t");
    assert.ok((await move(1, gm, ID(4), "Clayfield")).status >= 400);
    assert.equal((await api(vNew, 1, gm, { action: "manager_team" })).status, 200);
    const p = await login(vProd, 1);
    assert.equal((await api(vProd, 1, p, { action: "manager_team" })).status, 200);
  });
} finally {
  db.stop();
}
log(failures ? `\n${failures} CHECK(S) FAILED` : "\nALL MOVE UNIT CHECKS PASSED");
process.exit(failures ? 1 : 0);
