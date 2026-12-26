// DGX || Meteoric Boost: admins create logins, reset passwords, switch logins off and delete them.
// Only callers whose profile is an active admin can use it.

import { createClient } from "npm:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "content-type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });

  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false },
  });

  const jwt = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  const { data: who } = await sb.auth.getUser(jwt);
  if (!who?.user) return json({ error: "Please log in again." }, 401);
  const { data: me } = await sb.from("profiles").select("role, active").eq("id", who.user.id).single();
  if (me?.role !== "admin" || !me?.active) return json({ error: "Admins only." }, 403);

  let body: Record<string, any> = {};
  try { body = await req.json(); } catch { return json({ error: "Bad request." }, 400); }

  const { data: dom } = await sb.from("settings").select("value").eq("key", "email_domain").single();
  const domain = (dom?.value as string) || "dgxhq.local";

  if (body.action === "create") {
    const username = String(body.username ?? "").trim().toLowerCase();
    const displayName = String(body.display_name ?? "").trim();
    const password = String(body.password ?? "");
    if (!/^[a-z0-9._]{2,30}$/.test(username)) return json({ error: "ID can use small letters, numbers, dot and underscore (2-30 characters)." }, 400);
    if (!displayName) return json({ error: "Enter the editor's name." }, 400);
    if (password.length < 6) return json({ error: "Password needs at least 6 characters." }, 400);

    const { data, error } = await sb.auth.admin.createUser({
      email: `${username}@${domain}`,
      password,
      email_confirm: true,
      user_metadata: { display_name: displayName },
    });
    if (error) {
      const taken = /already|registered|exists/i.test(error.message);
      return json({ error: taken ? "That ID is already taken." : error.message }, 400);
    }
    // The new-user trigger makes a profile; set the role the admin picked.
    const role = body.role === "admin" ? "admin" : "editor";
    if (data.user?.id) await sb.from("profiles").update({ role }).eq("id", data.user.id);
    return json({ ok: true, id: data.user?.id, role });
  }

  if (body.action === "reset_password") {
    const password = String(body.password ?? "");
    if (password.length < 6) return json({ error: "Password needs at least 6 characters." }, 400);
    const { error } = await sb.auth.admin.updateUserById(String(body.user_id), { password });
    if (error) return json({ error: error.message }, 400);
    return json({ ok: true });
  }

  if (body.action === "set_active") {
    const active = !!body.active;
    if (String(body.user_id) === who.user.id && !active) return json({ error: "You can't switch off your own login." }, 400);
    const { error } = await sb.auth.admin.updateUserById(String(body.user_id), {
      ban_duration: active ? "none" : "876000h",
    });
    if (error) return json({ error: error.message }, 400);
    await sb.from("profiles").update({ active }).eq("id", body.user_id);
    return json({ ok: true });
  }

  if (body.action === "delete") {
    const id = String(body.user_id ?? "");
    if (!id) return json({ error: "Pick a login." }, 400);
    if (id === who.user.id) return json({ error: "You can't delete your own login." }, 400);
    // Unfinished videos go back into the topic pool. Finished work stays under their name.
    await sb.from("assignments").delete().eq("editor_id", id).in("status", ["claimed", "changes"]);
    const { error } = await sb.auth.admin.deleteUser(id);
    if (error) return json({ error: error.message }, 400);
    return json({ ok: true });
  }

  return json({ error: "Unknown action." }, 400);
});
