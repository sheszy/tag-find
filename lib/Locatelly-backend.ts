import { createHash, createHmac } from "node:crypto";

type SupabaseConfig = {
  url: string;
  serviceRoleKey: string;
};

export class BackendNotConfiguredError extends Error {
  constructor() {
    super("Cloud features need SUPABASE_URL and the required server-side Supabase keys configured.");
    this.name = "BackendNotConfiguredError";
  }
}

export class SupabaseRequestError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message);
    this.name = "SupabaseRequestError";
  }
}

export type SupabaseUser = {
  id: string;
  email?: string;
};

function getSupabaseAnonKey(): string {
  const anonKey =
    process.env.SUPABASE_ANON_KEY ||
    process.env.SUPABASE_PUBLISHABLE_KEY;
  if (!anonKey) throw new BackendNotConfiguredError();
  return anonKey;
}

export async function getSupabaseUser(accessToken: string): Promise<SupabaseUser> {
  const { url } = getSupabaseConfig();
  const response = await fetch(`${url}/auth/v1/user`, {
    cache: "no-store",
    headers: {
      apikey: getSupabaseAnonKey(),
      Authorization: `Bearer ${accessToken}`,
    },
  });
  if (!response.ok) {
    throw new SupabaseRequestError("Sign in again to continue.", 401);
  }
  const user: unknown = await response.json();
  if (!user || typeof user !== "object" || !("id" in user) || typeof user.id !== "string") {
    throw new SupabaseRequestError("Supabase returned an invalid account.", 502);
  }
  return {
    id: user.id,
    ...("email" in user && typeof user.email === "string" ? { email: user.email } : {}),
  };
}

export function getBearerToken(request: Request): string | null {
  const authorization = request.headers.get("authorization");
  return authorization ? /^Bearer\s+(.+)$/i.exec(authorization)?.[1] ?? null : null;
}

export async function requireSupabaseUser(request: Request): Promise<SupabaseUser> {
  const accessToken = getBearerToken(request);
  if (!accessToken) throw new SupabaseRequestError("Sign in to use account features.", 401);
  return getSupabaseUser(accessToken);
}

export function getSupabaseConfig(): SupabaseConfig {
  const url = process.env.SUPABASE_URL?.replace(/\/+$/, "");
  const serviceRoleKey =
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.SUPABASE_SECRET_KEY;
  if (!url || !serviceRoleKey) throw new BackendNotConfiguredError();

  const parsedUrl = new URL(url);
  const isLocalhost = ["localhost", "127.0.0.1", "::1", "[::1]"].includes(parsedUrl.hostname);
  if (parsedUrl.protocol !== "https:" && !isLocalhost) {
    throw new Error("SUPABASE_URL must use HTTPS.");
  }

  return { url, serviceRoleKey };
}

export async function supabaseRest<T>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const { url, serviceRoleKey } = getSupabaseConfig();
  const response = await fetch(`${url}/rest/v1/${path}`, {
    ...init,
    cache: "no-store",
    headers: {
      apikey: serviceRoleKey,
      Authorization: `Bearer ${serviceRoleKey}`,
      "Content-Type": "application/json",
      ...init.headers,
    },
  });

  if (!response.ok) {
    const detail = await response.text();
    console.error("Supabase request failed:", response.status, detail);
    const errorCode = /"code"\s*:\s*"([A-Z0-9]+)"/i.exec(detail)?.[1];
    let supabaseMessage = "";
    try {
      const payload: unknown = JSON.parse(detail);
      if (payload && typeof payload === "object" && "message" in payload && typeof payload.message === "string") {
        supabaseMessage = payload.message;
      }
    } catch (error) {
      console.warn("Supabase returned a non-JSON error response.", error);
    }
    if (detail.includes("rate limit exceeded")) {
      throw new SupabaseRequestError("Too many requests. Please wait and try again later.", 429, errorCode);
    }
    if (response.status === 401) {
      throw new SupabaseRequestError("Supabase rejected the server key. Check SUPABASE_SERVICE_ROLE_KEY in .env.local.", 503, errorCode);
    }
    if (/"code"\s*:\s*"(?:42P01|42703|42883|PGRST202|PGRST204|PGRST205)"/.test(detail)) {
      throw new SupabaseRequestError(
        "The Supabase database schema is missing required tables, columns, or functions. Apply all SQL files in supabase/migrations in timestamp order.",
        503,
        errorCode,
      );
    }
    if (errorCode === "P0001") {
      const knownFunctionErrors: Record<string, { message: string; status: number }> = {
        "invalid finder report": {
          message: "The finder report was rejected. Check that the message and optional coordinates are valid.",
          status: 400,
        },
        "invalid legacy finder report": {
          message: "The offline QR report was rejected because its item details or report fields are incomplete.",
          status: 400,
        },
        "invalid finder account": {
          message: "The finder account could not be verified. Sign in again or send the report anonymously.",
          status: 400,
        },
        "item not found": {
          message: "This QR item is no longer available in the cloud. Rescan the current tag or ask the owner to sync it.",
          status: 404,
        },
      };
      const knownError = knownFunctionErrors[supabaseMessage];
      if (knownError) {
        throw new SupabaseRequestError(knownError.message, knownError.status, errorCode);
      }
    }
    if (["23502", "23503", "23514"].includes(errorCode || "")) {
      throw new SupabaseRequestError(
        `The cloud database rejected a report field or relationship (${errorCode}). Verify the latest Supabase migrations are applied.`,
        502,
        errorCode,
      );
    }
    if (errorCode === "42501") {
      throw new SupabaseRequestError(
        "The cloud server is missing permission for this operation. Verify its service-role key and database grants.",
        503,
        errorCode,
      );
    }
    const diagnostic = errorCode ? ` (Supabase error ${errorCode})` : ` (HTTP ${response.status})`;
    throw new SupabaseRequestError(
      `The cloud service could not complete the request${diagnostic}.`,
      502,
      errorCode,
    );
  }

  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

export function hashOwnerToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function hashRateLimitKey(value: string): string {
  const { serviceRoleKey } = getSupabaseConfig();
  return createHmac("sha256", serviceRoleKey).update(value).digest("hex");
}

export function hasValidOwnerToken(value: string | null): value is string {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}
