// Minimal Express app for ZipLoom's deploy tests (artifact_mode: app, and Cloudflare Workers).
//
// Deliberately boring: if a deploy of this fails, the fault is in the deploy
// path, not in the application. Keep it that way.
//
// It also carries a tiny two-account API for ZipLoom's Live Access Check proof
// (2026-12-14). Two test accounts sign in with a bearer token set as an
// environment variable on the deployed app (CANARY_TOKEN_A, CANARY_TOKEN_B).
// Without both variables those routes answer 503 and nothing else changes.
//
//   GET /api/notes/:id        the note, only for the account that owns it (correct)
//   GET /api/leaky/notes/:id  any signed-in account gets any note (DELIBERATELY WRONG:
//                             the Access Check must report it as exposed)
//
// The notes are fixed sample text. Nothing is stored and nothing can be written.
const express = require("express");
const { timingSafeEqual, createHmac } = require("node:crypto");

const app = express();
const port = process.env.PORT || 3000;
const STARTED_AT = new Date().toISOString();

const NOTES = {
  a1: { id: "a1", owner: "a", text: "Sample note that belongs to test account A." },
  b1: { id: "b1", owner: "b", text: "Sample note that belongs to test account B." },
};

function sameToken(given, expected) {
  if (typeof given !== "string" || typeof expected !== "string" || expected.length < 24) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

// Who is calling: "a", "b", null (no or wrong token), or "unconfigured".
function caller(req) {
  const tokenA = process.env.CANARY_TOKEN_A;
  const tokenB = process.env.CANARY_TOKEN_B;
  if (!tokenA || !tokenB) return "unconfigured";
  const header = req.get("authorization") || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (sameToken(token, tokenA)) return "a";
  if (sameToken(token, tokenB)) return "b";
  return null;
}

app.get("/", (_req, res) => {
  res.status(200).send("ziploom-deploy-canary-app ok\n");
});

// Optional: set this as the project's health path to exercise the smoke test's
// health check. Without it that check is SKIPPED, not failed.
app.get("/healthz", (_req, res) => {
  res.status(200).json({ status: "ok", startedAt: STARTED_AT });
});

app.get("/api/notes/:id", (req, res) => {
  const who = caller(req);
  if (who === "unconfigured") return res.status(503).json({ error: "test accounts not configured" });
  if (!who) return res.status(401).json({ error: "sign in" });
  const note = NOTES[req.params.id];
  if (!note || note.owner !== who) return res.status(404).json({ error: "not found" });
  res.status(200).json(note);
});

// DELIBERATELY WRONG, for the Access Check proof: it checks that the caller is
// signed in but not that the note is theirs.
app.get("/api/leaky/notes/:id", (req, res) => {
  const who = caller(req);
  if (who === "unconfigured") return res.status(503).json({ error: "test accounts not configured" });
  if (!who) return res.status(401).json({ error: "sign in" });
  const note = NOTES[req.params.id];
  if (!note) return res.status(404).json({ error: "not found" });
  res.status(200).json(note);
});

// Signed POST for ZipLoom Scheduled Jobs (2026-12-14 proof). ZipLoom sends
// ZipLoom-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>"> under the
// job's signing key, kept here as CANARY_JOB_KEY. Unsigned, stale or wrong = 401.
app.post("/healthz", express.text({ type: "*/*" }), (req, res) => {
  const key = process.env.CANARY_JOB_KEY;
  if (!key) return res.status(503).json({ error: "job key not configured" });
  const m = String(req.get("ziploom-signature") || "").match(/^t=(\d{1,12}),v1=([0-9a-f]{64})$/);
  if (!m) return res.status(401).json({ error: "unsigned" });
  const t = Number(m[1]);
  if (Math.abs(Math.floor(Date.now() / 1000) - t) > 300) return res.status(401).json({ error: "stale" });
  const body = typeof req.body === "string" ? req.body : "";
  const want = Buffer.from(createHmac("sha256", key).update(`${t}.${body}`).digest("hex"), "hex");
  const got = Buffer.from(m[2], "hex");
  if (got.length !== want.length || !timingSafeEqual(got, want)) return res.status(401).json({ error: "bad signature" });
  res.status(200).json({ status: "ok", ran: "scheduled job", at: new Date().toISOString() });
});

// 0.0.0.0, never 127.0.0.1: the app runs inside Docker and is reached through a
// published host port. Binding to loopback would make the container unreachable
// while the process looked healthy from inside it.
app.listen(port, "0.0.0.0", () => {
  console.log(`ziploom-deploy-canary-app listening on ${port}`);
});
