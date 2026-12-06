// PALA register-device – legt ein Cyberdeck an und gibt den Token EINMAL aus.
// Deploy:  supabase functions deploy register-device
// (JWT-Prüfung bleibt an: nur angemeldete Website-Nutzer dürfen das.)
import { createClient } from "jsr:@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const MAX_DEVICES = 10;

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function randomToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json(405, { error: "method_not_allowed" });

  const db = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } });
  const jwt = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  const { data: auth, error: authErr } = await db.auth.getUser(jwt);
  if (authErr || !auth?.user) return json(401, { error: "unauthorized" });
  const userId = auth.user.id;

  let name = "Cyberdeck";
  try {
    const body = await req.json();
    if (typeof body?.name === "string" && body.name.trim()) name = body.name.trim().slice(0, 48);
  } catch { /* leerer Body -> Standardname */ }

  const { count } = await db.from("devices").select("id", { count: "exact", head: true })
    .eq("user_id", userId).is("revoked_at", null);
  if ((count ?? 0) >= MAX_DEVICES) return json(400, { error: `Maximal ${MAX_DEVICES} aktive Geräte.` });

  const token = randomToken();
  const { data, error } = await db.from("devices")
    .insert({ user_id: userId, name, token_hash: await sha256Hex(token) })
    .select("id").single();
  if (error) return json(500, { error: "Gerät konnte nicht angelegt werden." });

  return json(200, { device_id: data.id, device_token: token });
});
