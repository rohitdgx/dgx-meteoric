// DGX || Meteoric Boost: pulls clients and videos from the Meteoric portal.
// Runs on a daily schedule (with the SYNC_TOKEN secret) or when an admin presses "Sync now".
//
// Secrets to set in Supabase (Edge Functions -> Secrets):
//   PORTAL_PASSWORD  the portal login password (you type it there, it never goes in the code)
//   SYNC_TOKEN       any long random text, also used by the daily schedule
//   PORTAL_URL       optional, defaults to https://v3.meteoricboost.pages.dev

import { createClient } from "npm:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-sync-token",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "content-type": "application/json" } });

// Pull every http(s) link out of a text, even when two links are stuck together with no space
const urlsIn = (text: unknown): string[] =>
  String(text ?? "").match(/https?:\/\/.+?(?=https?:\/\/|[\s"'<>]|$)/g) ?? [];

type Link = { url: string; name: string };
const toLinks = (value: unknown, fallbackName = ""): Link[] => {
  if (!value) return [];
  if (typeof value === "string") return urlsIn(value).map((url) => ({ url, name: fallbackName }));
  if (Array.isArray(value)) return value.flatMap((v) => toLinks(v, fallbackName));
  if (typeof value === "object") {
    const o = value as Record<string, unknown>;
    const url = String(o.url ?? o.href ?? o.link ?? "");
    const name = String(o.name ?? o.label ?? o.title ?? fallbackName);
    return /^https?:\/\//.test(url) ? [{ url, name }] : [];
  }
  return [];
};
const uniq = (links: Link[]) => {
  const seen = new Set<string>();
  return links.filter((l) => (seen.has(l.url) ? false : (seen.add(l.url), true)));
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });

  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false },
  });

  // Who is calling: the daily schedule (token) or a logged-in admin
  const syncToken = Deno.env.get("SYNC_TOKEN");
  let allowed = !!syncToken && req.headers.get("x-sync-token") === syncToken;
  if (!allowed) {
    const jwt = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
    const { data } = await sb.auth.getUser(jwt);
    if (data?.user) {
      const { data: p } = await sb.from("profiles").select("role, active").eq("id", data.user.id).single();
      allowed = p?.role === "admin" && p?.active === true;
    }
  }
  if (!allowed) return json({ error: "Only admins can sync." }, 401);

  const portal = (Deno.env.get("PORTAL_URL") ?? "https://v3.meteoricboost.pages.dev").replace(/\/$/, "");
  const password = Deno.env.get("PORTAL_PASSWORD");
  if (!password) return json({ error: "Set the PORTAL_PASSWORD secret in Supabase first." }, 500);

  // 1. Log in to the portal
  const login = await fetch(`${portal}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ password }),
  });
  if (!login.ok) return json({ error: `Portal login failed (${login.status}). Check PORTAL_PASSWORD.` }, 502);
  const cookie = login.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");

  // 2. Fetch everything the portal knows
  const res = await fetch(`${portal}/api/v3/state`, { headers: { cookie } });
  if (!res.ok) return json({ error: `Portal data request failed (${res.status}).` }, 502);
  const state = await res.json();
  const now = new Date().toISOString();

  // 3. Clients
  const clients = (state.clients ?? []).map((c: Record<string, unknown>) => ({
    id: String(c.id),
    name: String(c.name ?? c.id),
    handle: (c.handle as string) || null,
    archived: !!c.archived,
    synced_at: now,
  }));
  if (clients.length) {
    const { error } = await sb.from("clients").upsert(clients, { onConflict: "id" });
    if (error) return json({ error: "Saving clients failed: " + error.message }, 500);
  }
  const clientIds = new Set(clients.map((c: { id: string }) => c.id));

  // 4. Videos. Brief and pool settings are ours, so they are never overwritten here.
  const videos = (state.videos ?? [])
    .filter((v: Record<string, unknown>) => clientIds.has(String(v.clientId)))
    .map((v: Record<string, any>) => {
      const names: Record<string, string> = v.arollNames ?? {};
      const aroll = urlsIn(v.aroll).map((url) => ({ url, name: names[url] ?? "" }));
      const folders = toLinks(v.raws, "Raw files folder");
      const extra = toLinks(v.links);
      const frame = v.frame?.share || v.frame?.url || v.draft || null;
      return {
        id: String(v.id),
        client_id: String(v.clientId),
        n: typeof v.n === "number" ? v.n : null,
        title: String(v.title ?? "Untitled"),
        post_date: v.date || null,
        portal_status: v.status ?? null,
        format: v.format ?? null,
        topic_on_top: v.tot || null,
        script: v.script || null,
        caption: v.cap || null,
        brand: v.brand || null,
        raw_links: uniq([...aroll, ...folders, ...extra]),
        ref_links: uniq(toLinks(v.ref, "Reference")),
        portal_draft: frame,
        synced_at: now,
      };
    });

  for (let i = 0; i < videos.length; i += 200) {
    const { error } = await sb.from("videos").upsert(videos.slice(i, i + 200), { onConflict: "id" });
    if (error) return json({ error: "Saving videos failed: " + error.message }, 500);
  }

  // 5. Attach work imported from the old Google Sheets
  const { data: imported } = await sb.rpc("apply_pending_imports");

  await sb.from("settings").upsert({ key: "last_sync", value: now, updated_at: now });

  return json({ ok: true, clients: clients.length, videos: videos.length, imported: imported ?? 0, at: now });
});
