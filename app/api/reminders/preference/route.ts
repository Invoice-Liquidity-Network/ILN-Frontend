import { NextRequest, NextResponse } from 'next/server';
import { StrKey } from '@stellar/stellar-sdk';
import { getSupabaseAdmin } from '@/lib/supabase';
import { checkRateLimit, getClientKey } from '@/lib/rate-limit';

/**
 * Reminder preference access for the connected wallet (#1395).
 *
 * The browser no longer reads reminder_preferences directly with the anon key.
 * These routes run with the service role and expose the least that the UI needs.
 *
 *   GET   /api/reminders/preference?address=G...  -> { exists, enabled, maskedEmail }
 *   PATCH /api/reminders/preference  { address, enabled } -> { success, enabled }
 *
 * Authorization (interim): the address is trusted as supplied, the same as
 * POST /api/reminders. Wallet-proof authentication is tracked separately. Until
 * it lands, these routes:
 *   - never return a full email address, only a masked form;
 *   - only change the `enabled` flag, never the destination email.
 */

const PRIVATE_HEADERS = { 'Cache-Control': 'no-store, max-age=0' };
const GET_LIMIT = 20;
const PATCH_LIMIT = 10;
const WINDOW_MS = 60 * 1000;

export function maskEmail(email: string): string {
  const at = email.indexOf('@');
  if (at <= 0) return '***';
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  return `${local[0]}***@${domain}`;
}

function parseAddress(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return StrKey.isValidEd25519PublicKey(trimmed) ? trimmed : null;
}

function rateLimited(retryAfterSeconds: number) {
  return NextResponse.json(
    { error: 'Too many requests' },
    { status: 429, headers: { ...PRIVATE_HEADERS, 'Retry-After': String(retryAfterSeconds) } }
  );
}

export async function GET(req: NextRequest) {
  const limit = checkRateLimit(
    `reminders-preference-get:${getClientKey(req)}`,
    GET_LIMIT,
    WINDOW_MS
  );
  if (!limit.allowed) return rateLimited(limit.retryAfterSeconds);

  const address = parseAddress(req.nextUrl.searchParams.get('address'));
  if (!address) {
    return NextResponse.json(
      { error: 'Invalid Stellar address' },
      { status: 400, headers: PRIVATE_HEADERS }
    );
  }

  try {
    const { data, error } = await getSupabaseAdmin()
      .from('reminder_preferences')
      .select('email, enabled')
      .eq('address', address)
      .maybeSingle();
    if (error) throw error;

    if (!data) {
      return NextResponse.json(
        { exists: false, enabled: false, maskedEmail: null },
        { headers: PRIVATE_HEADERS }
      );
    }
    return NextResponse.json(
      {
        exists: true,
        enabled: Boolean(data.enabled),
        maskedEmail: maskEmail(String(data.email)),
      },
      { headers: PRIVATE_HEADERS }
    );
  } catch (error) {
    console.error('Error reading reminder preference:', error);
    return NextResponse.json(
      { error: 'Failed to load preference' },
      { status: 500, headers: PRIVATE_HEADERS }
    );
  }
}

export async function PATCH(req: NextRequest) {
  const limit = checkRateLimit(
    `reminders-preference-patch:${getClientKey(req)}`,
    PATCH_LIMIT,
    WINDOW_MS
  );
  if (!limit.allowed) return rateLimited(limit.retryAfterSeconds);

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { error: 'Invalid request body' },
      { status: 400, headers: PRIVATE_HEADERS }
    );
  }

  const record = body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  const address = parseAddress(record.address);
  if (!address) {
    return NextResponse.json(
      { error: 'Invalid Stellar address' },
      { status: 400, headers: PRIVATE_HEADERS }
    );
  }
  if (typeof record.enabled !== 'boolean') {
    return NextResponse.json(
      { error: 'Invalid enabled flag' },
      { status: 400, headers: PRIVATE_HEADERS }
    );
  }

  try {
    const { data, error } = await getSupabaseAdmin()
      .from('reminder_preferences')
      .update({ enabled: record.enabled, updated_at: new Date().toISOString() })
      .eq('address', address)
      .select('address');
    if (error) throw error;

    if (!data || data.length === 0) {
      return NextResponse.json(
        { error: 'No reminder preference for this address' },
        { status: 404, headers: PRIVATE_HEADERS }
      );
    }
    return NextResponse.json(
      { success: true, enabled: record.enabled },
      { headers: PRIVATE_HEADERS }
    );
  } catch (error) {
    console.error('Error updating reminder preference:', error);
    return NextResponse.json(
      { error: 'Failed to update preference' },
      { status: 500, headers: PRIVATE_HEADERS }
    );
  }
}
