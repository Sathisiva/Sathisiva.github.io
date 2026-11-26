import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const sections = ["trips", "stock", "franchises", "rents", "trucks"] as const;
type Section = (typeof sections)[number];
const supabaseUrl = Deno.env.get("SUPABASE_URL");
const anonKey = Deno.env.get("SUPABASE_PUBLISHABLE_KEY") ?? Deno.env.get("SUPABASE_ANON_KEY");
const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
const appUrl = Deno.env.get("APP_URL");

if (!supabaseUrl || !anonKey || !serviceRoleKey || !appUrl) {
  throw new Error("Required Supabase or APP_URL environment variables are missing.");
}

const appOrigin = new URL(appUrl).origin;
const adminClient = createClient(supabaseUrl, serviceRoleKey, {
  auth: { autoRefreshToken: false, persistSession: false },
});

function response(body: unknown, status: number, origin: string | null): Response {
  const headers = new Headers({
    "Content-Type": "application/json",
    "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  });
  if (origin === appOrigin) headers.set("Access-Control-Allow-Origin", appOrigin);
  return new Response(JSON.stringify(body), { status, headers });
}

function isPermissions(value: unknown): value is Section[] {
  return Array.isArray(value) &&
    value.every((item): item is Section =>
      typeof item === "string" && sections.includes(item as Section)
    ) &&
    new Set(value).size === value.length;
}

Deno.serve(async (request) => {
  const origin = request.headers.get("origin");
  if (request.method === "OPTIONS") {
    return response({}, 200, origin);
  }
  if (origin !== appOrigin) return response({ error: "Origin is not allowed." }, 403, origin);
  if (request.method !== "POST") return response({ error: "Method not allowed." }, 405, origin);

  const authorization = request.headers.get("authorization");
  if (!authorization?.startsWith("Bearer ")) {
    return response({ error: "Sign in as an administrator to continue." }, 401, origin);
  }

  const userClient = createClient(supabaseUrl, anonKey, {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { headers: { Authorization: authorization } },
  });
  const { data: userData, error: authError } = await userClient.auth.getUser();
  if (authError || !userData.user) {
    return response({ error: "Your session is invalid or expired." }, 401, origin);
  }

  const { data: profile, error: profileError } = await adminClient
    .from("profiles")
    .select("is_admin")
    .eq("user_id", userData.user.id)
    .maybeSingle();
  if (profileError) return response({ error: "Could not verify administrator access." }, 500, origin);
  if (!profile?.is_admin) return response({ error: "Administrator access is required." }, 403, origin);

  let action: Record<string, unknown>;
  try {
    const body: unknown = await request.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return response({ error: "Request body must be a JSON object." }, 400, origin);
    }
    action = body as Record<string, unknown>;
  } catch {
    return response({ error: "Request body must be valid JSON." }, 400, origin);
  }

  if (action.action === "list") {
    const { data: profiles, error: listError } = await adminClient
      .from("profiles")
      .select("user_id,email,is_admin,permissions")
      .order("email");
    if (listError) return response({ error: "Could not load users." }, 500, origin);
    return response({ users: profiles }, 200, origin);
  }

  if (action.action === "invite") {
    const email = typeof action.email === "string" ? action.email.trim().toLowerCase() : "";
    if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return response({ error: "Enter a valid email address." }, 400, origin);
    }
    if (!isPermissions(action.permissions)) {
      return response({ error: "Choose valid section permissions." }, 400, origin);
    }
    if (!action.permissions.length) {
      return response({ error: "Choose at least one section for a new user." }, 400, origin);
    }

    const { data: invitation, error: inviteError } = await adminClient.auth.admin
      .inviteUserByEmail(email, { redirectTo: appUrl });
    if (inviteError) return response({ error: inviteError.message }, 400, origin);
    if (!invitation.user) {
      return response({ error: "The invitation did not return a user record." }, 500, origin);
    }

    const { error: insertError } = await adminClient.from("profiles").insert({
      user_id: invitation.user.id,
      email,
      is_admin: false,
      permissions: action.permissions,
    });
    if (insertError) {
      return response({
        error: "The invitation was sent, but its access profile could not be created. Ask the administrator to retry after checking the Supabase logs.",
      }, 500, origin);
    }
    return response({ message: `Invitation sent to ${email}.` }, 200, origin);
  }

  if (action.action === "permissions") {
    const userId = typeof action.userId === "string" ? action.userId : "";
    if (!userId || userId === userData.user.id) {
      return response({ error: "You cannot change your own account permissions." }, 400, origin);
    }
    if (!isPermissions(action.permissions)) {
      return response({ error: "Choose valid section permissions." }, 400, origin);
    }
    const { data: updatedProfile, error: updateError } = await adminClient
      .from("profiles")
      .update({ permissions: action.permissions })
      .eq("user_id", userId)
      .eq("is_admin", false)
      .select("user_id")
      .maybeSingle();
    if (updateError) return response({ error: "Could not update user permissions." }, 500, origin);
    if (!updatedProfile) return response({ error: "User was not found or is an administrator." }, 404, origin);
    return response({ message: "User permissions updated." }, 200, origin);
  }

  return response({ error: "Unknown action." }, 400, origin);
});
