// Deploy with Supabase CLI. Set APP_ORIGIN and RATE_LIMIT_SECRET as function secrets.
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided to deployed functions.
import { createClient } from 'npm:@supabase/supabase-js@2';

const APP_ORIGIN = Deno.env.get('APP_ORIGIN') ?? '';
const RATE_LIMIT_SECRET = Deno.env.get('RATE_LIMIT_SECRET') ?? '';
const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? '';
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const BUCKET = 'maqhaka-complaint-photos';
const MAX_FILES = 100;
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_TOTAL_BYTES = 50 * 1024 * 1024;
const MIME_EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp',
};
const CATEGORIES = new Set([
  'Metsi', 'Litsela kapa marokho', 'Mabone', 'Litšila le bohloeki',
  'Tšireletso', 'Litšebeletso tsa sechaba', 'Tse ling',
]);

const corsHeaders = {
  'Access-Control-Allow-Origin': APP_ORIGIN,
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Vary': 'Origin',
};
function json(status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
}
async function hashIp(ip: string) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(RATE_LIMIT_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(ip));
  return Array.from(new Uint8Array(signature), byte => byte.toString(16).padStart(2, '0')).join('');
}

Deno.serve(async (request: Request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (!APP_ORIGIN || !RATE_LIMIT_SECRET || !SUPABASE_URL || !SERVICE_KEY) return json(503, { error: 'Backend not configured.' });
  if (request.headers.get('origin') !== APP_ORIGIN) return json(403, { error: 'Origin not allowed.' });
  if (request.method !== 'POST') return json(405, { error: 'Method not allowed.' });

  const client = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
  const forwarded = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? 'unknown';
  const ipHash = await hashIp(forwarded);
  const { data: allowed, error: rateError } = await client.rpc('consume_maqhaka_submission_limit', { p_ip_hash: ipHash });
  if (rateError) return json(503, { error: 'Could not verify submission limit.' });
  if (!allowed) return json(429, { error: 'Too many submissions. Please try again later.' });

  let form: FormData;
  try { form = await request.formData(); } catch { return json(400, { error: 'Invalid form data.' }); }
  const name = String(form.get('name') ?? '').trim().slice(0, 100);
  const contact = String(form.get('contact') ?? '').trim().slice(0, 120);
  const area = String(form.get('area') ?? '').trim();
  const category = String(form.get('category') ?? '').trim();
  const details = String(form.get('details') ?? '').trim();
  const files = form.getAll('photos').filter((value): value is File => value instanceof File && value.size > 0);
  if (area.length < 2 || area.length > 160 || details.length < 10 || details.length > 3000 || !CATEGORIES.has(category)) {
    return json(400, { error: 'Please check the required complaint fields.' });
  }
  if (files.length > MAX_FILES) return json(400, { error: 'A maximum of 100 photos is allowed.' });
  let totalBytes = 0;
  for (const file of files) {
    if (!(file.type in MIME_EXTENSIONS) || file.size > MAX_FILE_BYTES) return json(400, { error: 'Photos must be JPG, PNG, or WebP and no larger than 5 MB each.' });
    totalBytes += file.size;
  }
  if (totalBytes > MAX_TOTAL_BYTES) return json(400, { error: 'The combined photo upload limit is 50 MB per complaint.' });

  const { data: complaint, error: insertError } = await client.from('maqhaka_complaints').insert({ name, contact, area, category, details }).select('id, created_at').single();
  if (insertError || !complaint) return json(500, { error: 'Could not save complaint.' });
  const uploaded: string[] = [];
  try {
    for (let index = 0; index < files.length; index += 1) {
      const file = files[index];
      const path = `${complaint.id}/${String(index + 1).padStart(3, '0')}.${MIME_EXTENSIONS[file.type]}`;
      const { error } = await client.storage.from(BUCKET).upload(path, file, { contentType: file.type, upsert: false });
      if (error) throw error;
      uploaded.push(path);
    }
    const { error: updateError } = await client.from('maqhaka_complaints').update({ photo_paths: uploaded }).eq('id', complaint.id);
    if (updateError) throw updateError;
  } catch (error) {
    if (uploaded.length) await client.storage.from(BUCKET).remove(uploaded);
    await client.from('maqhaka_complaints').delete().eq('id', complaint.id);
    console.error('Complaint attachment save failed', error);
    return json(500, { error: 'Could not safely save complaint photos. Please retry without photos or contact the administrator.' });
  }
  return json(201, { id: complaint.id, created_at: complaint.created_at });
});
