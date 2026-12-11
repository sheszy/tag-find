import { NextResponse } from "next/server";
import {
  BackendNotConfiguredError,
  requireSupabaseUser,
  supabaseRest,
  SupabaseRequestError,
} from "@/lib/Locatelly-backend";

export const runtime = "nodejs";

type ProfileRow = {
  user_id: string;
  coins: number;
  unlocked_items: string[];
  customizations: Record<string, string>;
  theme_palette: string;
  background_color: string;
  accent_color: string;
  username: string | null;
  full_name: string | null;
  birthday: string | null;
  phone: string | null;
  profile_notes: string | null;
  avatar_data_url: string | null;
  is_member: boolean;
  membership_tier: string | null;
  membership_expires_at: string | null;
  last_checkin_date: string | null;
  last_checkin_at: string | null;
  checkin_streak: number;
  ping_sound: string;
};

const THEME_PALETTES = new Set(["blue", "green", "red", "yellow", "purple", "teal", "black", "white"]);
const PING_SOUNDS = new Set(["classic-radar", "arcade-8bit", "urgent-double", "soft-bell", "silent", "custom"]);

function errorResponse(error: unknown) {
  const message = error instanceof Error ? error.message : "Could not load your Locatelly profile.";
  const status = error instanceof BackendNotConfiguredError ? 503
    : error instanceof SupabaseRequestError ? error.status : 502;
  return NextResponse.json({ error: message }, { status });
}

async function loadProfile(userId: string): Promise<ProfileRow> {
  const query = new URLSearchParams({
    user_id: `eq.${userId}`,
    select: "user_id,coins,unlocked_items,customizations,theme_palette,background_color,accent_color,username,full_name,birthday,phone,profile_notes,avatar_data_url,is_member,membership_tier,membership_expires_at,last_checkin_date,last_checkin_at,checkin_streak,ping_sound",
    limit: "1",
  });
  const rows = await supabaseRest<ProfileRow[]>(`tag_profiles?${query}`);
  if (rows[0]) return rows[0];

  const created = await supabaseRest<ProfileRow[]>("tag_profiles?on_conflict=user_id", {
    method: "POST",
    headers: { Prefer: "resolution=ignore-duplicates,return=representation" },
    body: JSON.stringify({ user_id: userId }),
  });
  if (created[0]) return created[0];
  const reloaded = await supabaseRest<ProfileRow[]>(`tag_profiles?${query}`);
  if (!reloaded[0]) throw new Error("Your Locatelly profile could not be created.");
  return reloaded[0];
}

export async function GET(request: Request) {
  try {
    const user = await requireSupabaseUser(request);
    const storedProfile = await loadProfile(user.id);
    const now = Date.now();
    const activeMember = storedProfile.is_member
      && (!storedProfile.membership_expires_at || Date.parse(storedProfile.membership_expires_at) > now);
    const nextCheckinAt = storedProfile.last_checkin_at
      ? new Date(Date.parse(storedProfile.last_checkin_at) + 24 * 60 * 60 * 1000).toISOString()
      : null;
    const profile = {
      ...storedProfile,
      is_member: activeMember,
      next_checkin_at: nextCheckinAt,
      checkin_available: !nextCheckinAt || Date.parse(nextCheckinAt) <= now,
    };
    return NextResponse.json({ user, profile });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function PATCH(request: Request) {
  let body: Record<string, unknown>;
  try {
    const parsed: unknown = await request.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
  }

  if (body.action === "ping_sound") {
    if (typeof body.ping_sound !== "string" || !PING_SOUNDS.has(body.ping_sound)) {
      return NextResponse.json({ error: "Choose a valid finder ping sound." }, { status: 400 });
    }
    try {
      const user = await requireSupabaseUser(request);
      const query = new URLSearchParams({
        user_id: `eq.${user.id}`,
        select: "ping_sound",
      });
      const rows = await supabaseRest<Array<{ ping_sound: string }>>(`tag_profiles?${query}`, {
        method: "PATCH",
        headers: { Prefer: "return=representation" },
        body: JSON.stringify({ ping_sound: body.ping_sound, updated_at: new Date().toISOString() }),
      });
      if (!rows[0]) throw new Error("Your finder ping preference could not be saved.");
      return NextResponse.json({ profile: rows[0] });
    } catch (error) {
      return errorResponse(error);
    }
  }

  if (body.action === "profile") {
    const updates: Record<string, string | null> = {};
    const textFields = [
      { key: "username", maxLength: 32, label: "Username" },
      { key: "full_name", maxLength: 100, label: "Full name" },
      { key: "phone", maxLength: 40, label: "Phone" },
      { key: "profile_notes", maxLength: 500, label: "Notes" },
    ];
    for (const field of textFields) {
      if (!(field.key in body)) continue;
      const value = body[field.key];
      if (typeof value !== "string" || value.length > field.maxLength) {
        return NextResponse.json({ error: `${field.label} must be ${field.maxLength} characters or fewer.` }, { status: 400 });
      }
      const trimmed = value.trim();
      if (field.key === "username" && trimmed && !/^[A-Za-z0-9._-]{3,32}$/.test(trimmed)) {
        return NextResponse.json({
          error: "Username must be 3–32 characters and use only letters, numbers, dots, underscores, or hyphens.",
        }, { status: 400 });
      }
      updates[field.key] = trimmed || null;
    }

    if ("birthday" in body) {
      const birthday = body.birthday;
      if (birthday !== null && (typeof birthday !== "string"
        || !/^\d{4}-\d{2}-\d{2}$/.test(birthday)
        || !Number.isFinite(Date.parse(`${birthday}T00:00:00Z`))
        || new Date(`${birthday}T00:00:00Z`).toISOString().slice(0, 10) !== birthday)) {
        return NextResponse.json({ error: "Enter a valid birthday." }, { status: 400 });
      }
      updates.birthday = typeof birthday === "string" ? birthday : null;
    }

    if ("avatar_data_url" in body) {
      const avatar = body.avatar_data_url;
      if (avatar !== null && (typeof avatar !== "string"
        || avatar.length > 550_000
        || !/^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/.test(avatar))) {
        return NextResponse.json({ error: "Choose a valid profile image smaller than 400 KB." }, { status: 400 });
      }
      updates.avatar_data_url = typeof avatar === "string" ? avatar : null;
    }

    for (const field of ["background_color", "accent_color"] as const) {
      if (!(field in body)) continue;
      const color = body[field];
      if (typeof color !== "string" || !/^#[0-9a-fA-F]{6}$/.test(color)) {
        return NextResponse.json({ error: "Colors must use six-digit hex format, such as #00008B." }, { status: 400 });
      }
      updates[field] = color.toLowerCase();
    }

    if (!Object.keys(updates).length) {
      return NextResponse.json({ error: "No profile details were provided." }, { status: 400 });
    }

    try {
      const user = await requireSupabaseUser(request);
      const query = new URLSearchParams({
        user_id: `eq.${user.id}`,
        select: "background_color,accent_color,username,full_name,birthday,phone,profile_notes,avatar_data_url",
      });
      const rows = await supabaseRest<Array<Pick<ProfileRow,
        "background_color" | "accent_color" | "username" | "full_name" | "birthday" | "phone" | "profile_notes" | "avatar_data_url"
      >>>(`tag_profiles?${query}`, {
        method: "PATCH",
        headers: { Prefer: "return=representation" },
        body: JSON.stringify({ ...updates, updated_at: new Date().toISOString() }),
      });
      if (!rows[0]) throw new Error("Your Locatelly profile could not be updated.");
      return NextResponse.json({ profile: rows[0] });
    } catch (error) {
      return errorResponse(error);
    }
  }

  if (body.action === "theme_palette") {
    if (typeof body.palette !== "string" || !THEME_PALETTES.has(body.palette)) {
      return NextResponse.json({ error: "Choose a valid theme palette." }, { status: 400 });
    }
    try {
      const user = await requireSupabaseUser(request);
      const query = new URLSearchParams({ user_id: `eq.${user.id}`, select: "theme_palette" });
      const rows = await supabaseRest<Array<{ theme_palette: string }>>(`tag_profiles?${query}`, {
        method: "PATCH",
        headers: { Prefer: "return=representation" },
        body: JSON.stringify({ theme_palette: body.palette, updated_at: new Date().toISOString() }),
      });
      if (!rows[0]) throw new Error("Your Locatelly profile could not be updated.");
      return NextResponse.json({ profile: rows[0] });
    } catch (error) {
      return errorResponse(error);
    }
  }

  if (body.action === "reset_theme") {
    try {
      const user = await requireSupabaseUser(request);
      const rows = await supabaseRest<Array<{ customizations: Record<string, string> }>>(
        "rpc/reset_tag_interface_theme",
        {
          method: "POST",
          body: JSON.stringify({ p_user_id: user.id }),
        },
      );
      if (!rows[0]) throw new Error("Your Locatelly profile could not be updated.");
      return NextResponse.json({ profile: { customizations: rows[0].customizations } });
    } catch (error) {
      return errorResponse(error);
    }
  }

  if (body.action === "reset_category") {
    if (!["theme", "dashboard_style", "qr_design"].includes(String(body.category))) {
      return NextResponse.json({ error: "Choose a valid cosmetic category." }, { status: 400 });
    }
    try {
      const user = await requireSupabaseUser(request);
      const rows = await supabaseRest<Array<{ customizations: Record<string, string> }>>(
        "rpc/reset_tag_cosmetic_category",
        {
          method: "POST",
          body: JSON.stringify({ p_user_id: user.id, p_category: String(body.category) }),
        },
      );
      if (!rows[0]) throw new Error("Your Locatelly profile could not be updated.");
      return NextResponse.json({ profile: { customizations: rows[0].customizations } });
    } catch (error) {
      return errorResponse(error);
    }
  }

  if (
    !["purchase", "equip", "unequip"].includes(String(body.action)) ||
    typeof body.cosmeticId !== "string" ||
    !/^[a-z0-9-]{2,64}$/.test(body.cosmeticId)
  ) {
    return NextResponse.json({ error: "Choose a valid cosmetic." }, { status: 400 });
  }

  try {
    const user = await requireSupabaseUser(request);
    const rpc = body.action === "purchase"
      ? "purchase_tag_cosmetic"
      : body.action === "equip"
        ? "equip_tag_cosmetic"
        : "unequip_tag_cosmetic";
    const result = await supabaseRest<Array<{
      purchased?: boolean;
      equipped?: boolean;
      unequipped?: boolean;
      coins?: number;
      unlocked_items?: string[];
      customizations?: Record<string, string>;
    }>>(`rpc/${rpc}`, {
      method: "POST",
      body: JSON.stringify({
        p_user_id: user.id,
        p_cosmetic_id: body.cosmeticId,
      }),
    });
    const row = result[0];
    if (!row) throw new Error("Supabase returned no cosmetic result.");

    if (body.action === "purchase") {
      const unlockedItems = row.unlocked_items ?? [];
      if (!row.purchased && !unlockedItems.includes(body.cosmeticId)) {
        return NextResponse.json({ error: "You do not have enough coins for this cosmetic.", profile: row }, { status: 409 });
      }
    } else if (body.action === "equip" && !row.equipped) {
      return NextResponse.json({ error: "Unlock this cosmetic before equipping it." }, { status: 403 });
    } else if (body.action === "unequip" && !row.unequipped) {
      return NextResponse.json({ error: "This cosmetic is not currently equipped." }, { status: 409 });
    }

    const profile = body.action === "purchase"
      ? { coins: row.coins, unlocked_items: row.unlocked_items }
      : { customizations: row.customizations };
    return NextResponse.json({ profile, alreadyUnlocked: body.action === "purchase" && !row.purchased });
  } catch (error) {
    return errorResponse(error);
  }
}
