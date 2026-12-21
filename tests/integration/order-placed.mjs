// Release check for marking supplier orders as placed (Stock → Order), on a
// production-like database, with the production server (baseline-v75) still
// working before and after.
// Synthetic data only: this repository is public.
// Run: node tests/integration/order-placed.mjs
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { resolve } from "node:path";
import { startProdLikeDb, root } from "./pgenv.mjs";
import { loadHandler, useDatabase, call, newDeviceSecret } from "./edge-loader.mjs";
import { ID, PIN, reseed } from "./seed.mjs";

const NEW = "20261121000000_stock_order_placed.sql";
const MIG = `supabase/migrations/${NEW}`;
const DOWN = "supabase/rollback/20261121000000_stock_order_placed.down.sql";
const NEW_SERVER = resolve(root, "supabase/functions/marinara-api-v2/Index.ts");
const PROD_SERVER = resolve(root, "tests/edge/baseline-v75.ts");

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
  const list = async (n, tok) => (await api(vNew, n, tok, { action: "manager_stock_list" })).body.data;
  const mark = (n, tok, supplier, placed, extra = {}) => api(vNew, n, tok, { action: "manager_stock_order_mark", supplier, placed, ...extra });
  const item = (n, tok, name, supplier) => api(vNew, n, tok, { action: "manager_stock_item_save", item: { name, group_name: "Test Group", supplier, unit: "ea", par: 10 } });
  const count = async (n, tok, names) => {
    const l = await list(n, tok);
    const lines = l.items.filter((i) => names.includes(i.name)).map((i) => ({ item_id: i.id, qty: 0 }));
    const r = await api(vNew, n, tok, { action: "manager_stock_count_save", lines });
    assert.equal(r.status, 200, JSON.stringify(r.body));
  };

  await check("before the migration: no marks; the stock list works", async () => {
    for (const [n, s] of [["Test Beans", "Test Veg Co"], ["Test Carrots", "Test Veg Co"], ["Test Milk", "Test Dairy Co"], ["Test Salt", ""]]) {
      assert.equal((await item(2, km, n, s)).status, 200);
    }
    await count(2, km, ["Test Beans", "Test Milk", "Test Salt"]);
    assert.ok((await mark(2, km, "Test Veg Co", true)).status >= 400);
    assert.equal((await list(2, km)).last_count.placed, undefined);
  });
  await check("migration applies, runs twice, closed to the public keys; production server keeps working", async () => {
    let r = db.psqlFile(MIG); assert.ok(r.ok, r.stderr);
    r = db.psqlFile(MIG); assert.ok(r.ok, r.stderr);
    for (const role of ["anon", "authenticated"]) {
      assert.equal(await one(`select has_table_privilege('${role}', 'public.stock_order_placed', 'select')`), "f");
      assert.equal(await one(`select has_function_privilege('${role}', 'public.manager_stock_order_mark(uuid,text,text,text,boolean)', 'execute')`), "f");
    }
    const p = await login(vProd, 2);
    const l = await api(vProd, 2, p, { action: "manager_stock_list" });
    assert.equal(l.status, 200);
    assert.deepEqual(l.body.data.last_count.placed, []);
  });
  await check("mark a supplier placed: everyone on that list sees it, with who and what it had", async () => {
    const r = await mark(2, km, "Test Veg Co", true);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const l = (await api(vNew, 1, gm, { action: "manager_stock_list", department: "Kitchen" })).body.data;
    assert.equal(l.department, "Kitchen");
    const p = l.last_count.placed;
    assert.equal(p.length, 1);
    assert.equal(p[0].supplier, "Test Veg Co");
    assert.equal(p[0].placed_by, "Test Kitchen Manager");
    assert.deepEqual(p[0].lines.map((x) => x.name), ["Test Beans"]);
    assert.equal((await mark(2, km, "", true)).status, 200, "items with no supplier");
    assert.deepEqual((await list(2, km)).last_count.placed.map((x) => x.supplier).sort(), ["", "Test Veg Co"]);
  });
  await check("more added after: the mark keeps what it had (the app shows the change); placed again updates it", async () => {
    await count(2, km, ["Test Carrots"]);
    let p = (await list(2, km)).last_count.placed.find((x) => x.supplier === "Test Veg Co");
    assert.deepEqual(p.lines.map((x) => x.name), ["Test Beans"]);
    assert.equal((await mark(2, km, "Test Veg Co", true)).status, 200);
    p = (await list(2, km)).last_count.placed.find((x) => x.supplier === "Test Veg Co");
    assert.deepEqual(p.lines.map((x) => x.name), ["Test Beans", "Test Carrots"]);
  });
  await check("unmark; Floor's list and staff are kept apart; bad input refused", async () => {
    assert.equal((await mark(2, km, "Test Veg Co", false)).status, 200);
    assert.deepEqual((await list(2, km)).last_count.placed.map((x) => x.supplier), [""]);
    const fl = await api(vNew, 3, fm, { action: "manager_stock_list" });
    assert.ok(!(fl.body.data.last_count?.placed || []).some((x) => x.supplier === "Test Veg Co"), "not on Floor's list");
    const st = await login(vNew, 4);
    assert.ok((await mark(4, st, "Test Veg Co", true)).status >= 400, "staff");
    assert.equal((await mark(2, km, "Test Veg Co", "yes")).status, 400);
    assert.equal((await mark(2, km, "x".repeat(81), true)).status, 200, "long names are cut like other stock text");
  });
  await check("a new count starts with no marks", async () => {
    assert.equal((await api(vNew, 2, km, { action: "manager_stock_count_close" })).status, 200);
    await count(2, km, ["Test Beans"]);
    assert.deepEqual((await list(2, km)).last_count.placed, []);
  });
  await check("rollback removes it; both servers still work", async () => {
    const r = db.psqlFile(DOWN); assert.ok(r.ok, r.stderr);
    assert.equal(await one(`select to_regclass('public.stock_order_placed') is null`), "t");
    assert.equal((await api(vNew, 2, km, { action: "manager_stock_list" })).status, 200);
    const p = await login(vProd, 2);
    assert.equal((await api(vProd, 2, p, { action: "manager_stock_list" })).status, 200);
  });
} finally {
  db.stop();
}
log(failures ? `\n${failures} CHECK(S) FAILED` : "\nALL ORDER PLACED CHECKS PASSED");
process.exit(failures ? 1 : 0);
