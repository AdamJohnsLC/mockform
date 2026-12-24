// Admin sign-in. The password is checked here, never in the browser, and the browser only gets a
// signed cookie that scripts can't read and that ends after 8 hours. The signing key comes from
// the stored hash (secret ADMIN_PASSWORD_HASH), so a new password signs everybody out.
// The secret may be "pbkdf2-sha256$<rounds>$<salt>$<hash>" (scripts/set-admin-password.mjs in the
// IELTS BUILDER project makes it) or the older plain SHA-256 of the password.
const HOURS = 8, COOKIE = "mf_admin";
const te = new TextEncoder();
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

const stored = (env) => String((env && env.ADMIN_PASSWORD_HASH) || "").trim();
function parse(v) {
  if (/^[0-9a-f]{64}$/i.test(v)) return { old: v.toLowerCase() };
  const [scheme, rounds, salt, hash] = v.split("$"), n = Number(rounds);
  return scheme === "pbkdf2-sha256" && Number.isInteger(n) && n >= 10000 && n <= 100000 && salt && hash ? { n, salt, hash } : null;
}
function same(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

export async function rightPassword(env, password) {
  const h = parse(stored(env));
  if (!h || typeof password !== "string" || !password || password.length > 200) return false;
  if (h.old) {
    const got = new Uint8Array(await crypto.subtle.digest("SHA-256", te.encode(password)));
    return same(te.encode([...got].map((x) => x.toString(16).padStart(2, "0")).join("")), te.encode(h.old));
  }
  const want = unb64(h.hash), key = await crypto.subtle.importKey("raw", te.encode(password), "PBKDF2", false, ["deriveBits"]);
  return same(new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: unb64(h.salt), iterations: h.n }, key, want.length * 8)), want);
}

const signKey = (env) => crypto.subtle.importKey("raw", te.encode("mockform admin:" + stored(env)), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);

export async function newSession(env, now = Date.now()) {
  const body = now + HOURS * 3600e3 + "." + crypto.randomUUID();
  return body + "." + b64(await crypto.subtle.sign("HMAC", await signKey(env), te.encode(body)));
}
export const sessionCookie = (value) => `${COOKIE}=${value}; Path=/; Max-Age=${value ? HOURS * 3600 : 0}; HttpOnly; Secure; SameSite=Strict`;

export async function signedIn(request, env, now = Date.now()) {
  const c = (request.headers.get("Cookie") || "").split(/;\s*/).find((x) => x.startsWith(COOKIE + "="));
  if (!c || !parse(stored(env))) return false;
  // Another website must not be able to use the admin's sign-in.
  const from = request.headers.get("Origin");
  if (from && from !== new URL(request.url).origin) return false;
  const m = /^(\d{13})\.([\w-]{36})\.([A-Za-z0-9+/=]+)$/.exec(c.slice(COOKIE.length + 1));
  if (!m || Number(m[1]) < now) return false;
  try { return await crypto.subtle.verify("HMAC", await signKey(env), unb64(m[3]), te.encode(m[1] + "." + m[2])); } catch (e) { return false; }
}

// Who is guessing: an address, or its /64 network for IPv6. Kept only as a hash.
export async function guesser(request) {
  const ip = request.headers.get("CF-Connecting-IP") || "local", net = ip.includes(":") ? ip.split(":").slice(0, 4).join(":") : ip;
  return b64(await crypto.subtle.digest("SHA-256", te.encode("admin " + net))).slice(0, 16);
}
