// Scheduled offer-expiry sweep (SPEC §4.2.3, §7.3): offers lapse
// server-side, never by clients noticing a countdown hit zero. Then the
// deadline reminders (00032): one per offer once less than a day is left.
// Schedule hourly (see docs/DEPLOYMENT.md). Runs with the service role —
// public.expire_offers() and public.remind_expiring_offers() are
// EXECUTE-revoked for end users.

import { createClient } from 'npm:@supabase/supabase-js@2'

const supabase = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
)

Deno.serve(async () => {
  // Expire first, so an overdue offer never gets a reminder.
  const expired = await supabase.rpc('expire_offers')
  if (expired.error) return new Response(expired.error.message, { status: 500 })
  const reminded = await supabase.rpc('remind_expiring_offers')
  if (reminded.error) return new Response(reminded.error.message, { status: 500 })
  return Response.json({ expired: expired.data, reminded: reminded.data })
})
