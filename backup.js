// Dated copies of everything people entered, one a day, kept 35 days: one compressed KV value,
// "backup:<date>". (KV's other copy of the lists follows every change within seconds, mistakes
// included.) Restoring first makes a copy of how things are now.
const KEEP_S = 35 * 86400;
export const PARTS = {
  registrations: ["Registrations", "CandidateLedger", "TelegramUsers", "TelegramDirectory"],
  results: ["Results", "LiveResults", "TestHistory", "TestAssignments", "SiteMarks"],
  settings: ["Settings", "Seats"],
  accounts: [], // people signed in through the bot, the teachers among them and the marks of every question, in the Accounts store
};
const NAME = /^backup:(\d{4}-\d{2}-\d{2}|before-\d{13}|now-\d{13})$/;
const through = async (bytes, s) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(s)).arrayBuffer());
const size = (raw) => { try { const v = JSON.parse(raw); return Array.isArray(v) ? v.length : v && typeof v === "object" ? Object.keys(v).length : 0; } catch (e) { return 0; } };

export async function makeBackup(env, name, accounts, now = Date.now()) {
  const db = env.MOCK_DB, data = { v: 1, at: new Date(now).toISOString(), kv: {}, accounts: null };
  for (const key of Object.values(PARTS).flat()) { const raw = await db.get(key); if (raw != null) data.kv[key] = raw; }
  if (accounts) data.accounts = await accounts({ op: "dump" });
  const packed = await through(new TextEncoder().encode(JSON.stringify(data)), new CompressionStream("gzip"));
  const metadata = { at: data.at, registrations: size(data.kv.Registrations), results: size(data.kv.Results), accounts: data.accounts ? data.accounts.users.length : 0, bytes: packed.length };
  await db.put("backup:" + name, packed, { expirationTtl: KEEP_S, metadata });
  return metadata;
}

export async function readBackup(env, name) {
  if (!NAME.test("backup:" + name)) return null;
  const packed = await env.MOCK_DB.get("backup:" + name, "arrayBuffer");
  if (!packed) return null;
  const data = JSON.parse(new TextDecoder().decode(await through(packed, new DecompressionStream("gzip"))));
  return data && data.v === 1 && data.kv ? data : null;
}

export async function listBackups(env) {
  const { keys } = await env.MOCK_DB.list({ prefix: "backup:" });
  return keys.filter((k) => NAME.test(k.name) && k.metadata).map((k) => Object.assign({ name: k.name.slice(7) }, k.metadata)).sort((a, b) => (a.at < b.at ? 1 : -1));
}

// parts: which of PARTS to put back. Everything else stays as it is.
export async function restoreBackup(env, name, parts, accounts, now = Date.now()) {
  const data = await readBackup(env, name);
  if (!data) return null;
  const before = "before-" + now;
  await makeBackup(env, before, accounts, now);
  for (const part of parts) {
    for (const key of PARTS[part] || []) {
      if (key in data.kv) await env.MOCK_DB.put(key, data.kv[key]);
      else await env.MOCK_DB.delete(key);
    }
    if (part === "accounts" && data.accounts && accounts) await accounts({ op: "load", data: data.accounts });
  }
  return { before, at: data.at };
}

// Called every hour: makes the day's copy when there is none yet (test times are Tashkent times).
export async function dailyBackup(env, accounts, now = Date.now()) {
  const day = new Date(now + 5 * 3600e3).toISOString().slice(0, 10);
  if ((await listBackups(env)).some((b) => b.name === day)) return null;
  await makeBackup(env, day, accounts, now);
  const kept = await readBackup(env, day); // a copy nobody can read is no copy
  if (!kept) throw new Error("The backup could not be read back");
  return day;
}
