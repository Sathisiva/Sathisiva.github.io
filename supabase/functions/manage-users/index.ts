import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const sections = ["trips", "stock", "franchises", "rents", "trucks"] as const;
type Section = (typeof sections)[number];
const usernamePattern = /^[a-z0-9][a-z0-9._-]{2,31}$/;
const authEmailForUsername = (username: string) => `${username}@users.mrb-transports.invalid`;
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
      .select("user_id,username,is_admin,permissions")
      .order("username");
    if (listError) return response({ error: "Could not load users." }, 500, origin);
    return response({ users: profiles }, 200, origin);
  }

  if (action.action === "create") {
    const username = typeof action.username === "string" ? action.username.trim().toLowerCase() : "";
    const password = typeof action.password === "string" ? action.password : "";
    if (!usernamePattern.test(username)) {
      return response({ error: "Username must be 3–32 characters and use letters, numbers, dots, underscores, or hyphens." }, 400, origin);
    }
    if (password.length < 10) {
      return response({ error: "Use an initial password with at least 10 characters." }, 400, origin);
    }
    if (!isPermissions(action.permissions)) {
      return response({ error: "Choose valid section permissions." }, 400, origin);
    }
    if (!action.permissions.length) {
      return response({ error: "Choose at least one section for a new user." }, 400, origin);
    }

    const { data: existingProfile, error: lookupError } = await adminClient
      .from("profiles")
      .select("user_id")
      .eq("username", username)
      .maybeSingle();
    if (lookupError) return response({ error: "Could not check whether that username is available." }, 500, origin);
    if (existingProfile) return response({ error: "That username is already in use." }, 409, origin);

    const email = authEmailForUsername(username);
    const { data: created, error: createError } = await adminClient.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { username },
    });
    if (createError) return response({ error: createError.message }, 400, origin);
    if (!created.user) return response({ error: "The user account could not be created." }, 500, origin);

    const { error: insertError } = await adminClient.from("profiles").insert({
      user_id: created.user.id,
      email,
      username,
      is_admin: false,
      permissions: action.permissions,
    });
    if (insertError) {
      const { error: rollbackError } = await adminClient.auth.admin.deleteUser(created.user.id);
      if (rollbackError) console.error("Could not remove the auth account after profile creation failed:", rollbackError);
      return response({ error: "The user profile could not be created. Check the Supabase logs before retrying." }, 500, origin);
    }

    return response({ message: `User “${username}” created. Share the username and initial password securely.` }, 200, origin);
  }

  if (action.action === "set-password") {
    const userId = typeof action.userId === "string" ? action.userId : "";
    const password = typeof action.password === "string" ? action.password : "";
    if (!userId || userId === userData.user.id) {
      return response({ error: "Use your account’s password settings to change your own password." }, 400, origin);
    }
    if (password.length < 10) {
      return response({ error: "Use a password with at least 10 characters." }, 400, origin);
    }
    const { data: target, error: targetError } = await adminClient
      .from("profiles")
      .select("is_admin")
      .eq("user_id", userId)
      .maybeSingle();
    if (targetError) return response({ error: "Could not check the target account." }, 500, origin);
    if (!target || target.is_admin) {
      return response({ error: "User was not found or is an administrator." }, 404, origin);
    }
    const { error: passwordError } = await adminClient.auth.admin.updateUserById(userId, { password });
    if (passwordError) return response({ error: passwordError.message }, 400, origin);
    return response({ message: "Password updated. Share it securely with the user." }, 200, origin);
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
