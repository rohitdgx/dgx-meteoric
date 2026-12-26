// Live mode: talks to your Supabase project.
const CDN = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';

export async function createLive(cfg) {
  const { createClient } = await import(CDN);
  const sb = createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY, {
    auth: { persistSession: true, autoRefreshToken: true },
  });
  const domain = cfg.EMAIL_DOMAIN || 'dgxhq.local';
  const must = ({ data, error }) => { if (error) throw new Error(error.message); return data; };
  let meCache = null;

  const fn = async (name, body) => {
    const { data: { session } } = await sb.auth.getSession();
    const res = await fetch(`${cfg.SUPABASE_URL}/functions/v1/${name}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', apikey: cfg.SUPABASE_ANON_KEY, Authorization: `Bearer ${session?.access_token}` },
      body: JSON.stringify(body || {}),
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(out.error || `Request failed (${res.status})`);
    return out;
  };

  const num = (v) => (typeof v === 'number' ? v : v == null ? null : Number(v));

  return {
    mode: 'live',
    async session() { const { data } = await sb.auth.getSession(); return data.session; },
    async signIn(username, password) {
      const email = `${String(username).trim().toLowerCase()}@${domain}`;
      const { error } = await sb.auth.signInWithPassword({ email, password });
      if (error) throw new Error(/invalid/i.test(error.message) ? 'Wrong ID or password.' : /banned/i.test(error.message) ? 'This login is switched off. Ask an admin.' : error.message);
      meCache = null;
    },
    async signOut() { meCache = null; await sb.auth.signOut(); },
    async me() {
      if (meCache) return meCache;
      const { data: { user } } = await sb.auth.getUser();
      if (!user) return null;
      meCache = must(await sb.from('profiles').select('*').eq('id', user.id).single());
      return meCache;
    },
    async settings() {
      const rows = must(await sb.from('settings').select('key, value'));
      const s = Object.fromEntries(rows.map((r) => [r.key, r.value]));
      return { editor_pay: num(s.editor_pay), late_cut_pct: num(s.late_cut_pct) ?? 10, claim_hours: num(s.claim_hours) ?? 24,
        revision_hours: num(s.revision_hours) ?? 24, last_sync: s.last_sync || null };
    },
    async saveSettings(obj) {
      const rows = Object.entries(obj).map(([key, value]) => ({ key, value: value === '' ? null : value, updated_at: new Date().toISOString() }));
      must(await sb.from('settings').upsert(rows));
    },
    async clients() { return must(await sb.from('clients').select('*').order('name')); },
    async rates() {
      const { data, error } = await sb.from('client_rates').select('client_id, budget');
      if (error) return {};
      return Object.fromEntries((data || []).map((r) => [r.client_id, Number(r.budget)]));
    },
    async saveRate(clientId, budget) {
      if (budget === null || budget === '') must(await sb.from('client_rates').delete().eq('client_id', clientId));
      else must(await sb.from('client_rates').upsert({ client_id: clientId, budget: Number(budget), updated_at: new Date().toISOString() }));
    },
    async editorRates() {
      const { data, error } = await sb.from('editor_rates').select('editor_id, client_id, pay');
      return error ? [] : data || [];
    },
    async setEditorRate(editorId, clientId, pay) {
      if (!clientId) throw new Error('Pick a client.');
      if (pay != null && !(pay >= 0)) throw new Error('Enter the pay in rupees.');
      return must(await sb.rpc('set_editor_rate', { p_editor: editorId, p_client: clientId, p_pay: pay }));
    },
    async paidImports() {
      const { data, error } = await sb.from('pending_imports').select('client_id, n').eq('client_paid', true);
      return error ? [] : data || [];
    },
    async videos() { return must(await sb.from('videos').select('*').order('post_date', { ascending: true }).limit(5000)); },
    async pool() { return must(await sb.rpc('get_pool')); },
    async assignments() { return must(await sb.from('assignments').select('*').limit(5000)); },
    async events(assignmentId) { return must(await sb.from('events').select('*').eq('assignment_id', assignmentId).order('at')); },
    async claim(videoId) { return must(await sb.rpc('claim_video', { p_video: videoId })); },
    async submit(assignmentId, link, note) { return must(await sb.rpc('submit_draft', { p_assignment: assignmentId, p_link: link, p_note: note || null })); },
    async review(assignmentId, action, notes) { return must(await sb.rpc('admin_review', { p_assignment: assignmentId, p_action: action, p_notes: notes || null })); },
    async assign(videoId, editorId) { return must(await sb.rpc('admin_assign', { p_video: videoId, p_editor: editorId })); },
    async release(assignmentId) { return must(await sb.rpc('admin_release', { p_assignment: assignmentId })); },
    async setFlag(assignmentId, field, value) {
      if (!['client_paid', 'editor_paid'].includes(field)) throw new Error('Not allowed.');
      must(await sb.from('assignments').update({ [field]: !!value }).eq('id', assignmentId));
    },
    async updateVideo(videoId, patch) {
      const allowed = {};
      ['brief', 'in_pool', 'extra_raw_links', 'script_override'].forEach((k) => { if (k in patch) allowed[k] = patch[k]; });
      must(await sb.from('videos').update(allowed).eq('id', videoId));
    },
    async editors() { return must(await sb.from('profiles').select('*').order('display_name')); },
    async createEditor(username, display_name, password, role) { return fn('admin-users', { action: 'create', username, display_name, password, role: role === 'admin' ? 'admin' : 'editor' }); },
    async resetPassword(userId, password) { return fn('admin-users', { action: 'reset_password', user_id: userId, password }); },
    async setActive(userId, active) { return fn('admin-users', { action: 'set_active', user_id: userId, active }); },
    async deleteEditor(userId) { return fn('admin-users', { action: 'delete', user_id: userId }); },
    async syncNow() { return fn('portal-sync', {}); },
  };
}
