// The hourly server sweeps (SPEC §7.3), so nothing waits on a client
// noticing a clock: offers lapse (§4.2.3), then deadline reminders go out
// (00032: one per offer once less than a day is left), then holding fees
// move through their year (00033, §4.2.4: renewal reminder, grace period,
// lapse), then families hear when a child has moved into an age group one
// of their daycares doesn't take (00034, §4.2.7). Schedule hourly (see
// docs/DEPLOYMENT.md). Runs with the service role: every function here is
// EXECUTE-revoked for end users.

import { createClient } from 'npm:@supabase/supabase-js@2'

const supabase = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
)

// Only the schedule may run this: pg_cron calls it with the service-role
// key (docs/DEPLOYMENT.md). The platform's own JWT check also lets the
// public anon key through, which would let anyone run the sweeps at will and
// read the counts back.
function fromSchedule(req: Request): boolean {
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  return !!key && req.headers.get('Authorization') === `Bearer ${key}`
}

Deno.serve(async (req) => {
  if (!fromSchedule(req)) return new Response('Forbidden', { status: 403 })
  // Expire first, so an overdue offer never gets a reminder.
  const expired = await supabase.rpc('expire_offers')
  if (expired.error) return new Response(expired.error.message, { status: 500 })
  const reminded = await supabase.rpc('remind_expiring_offers')
  if (reminded.error) return new Response(reminded.error.message, { status: 500 })
  const fees = await supabase.rpc('sweep_holding_fees')
  if (fees.error) return new Response(fees.error.message, { status: 500 })
  const ageOuts = await supabase.rpc('notify_age_outs')
  if (ageOuts.error) return new Response(ageOuts.error.message, { status: 500 })
  return Response.json({ expired: expired.data, reminded: reminded.data, fees: fees.data, ageOuts: ageOuts.data })
})
