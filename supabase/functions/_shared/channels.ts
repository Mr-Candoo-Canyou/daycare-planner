// Which channels a notification goes out on (SPEC §4.2.3): text message
// (only with a mobile number on file), app notification, email. The person
// chooses channels in "Your details", but a spot offer and an offer's
// deadline reminder are critical events: they go to every channel the person
// has, whatever they chose (W-2, 2027-01-01; before, the notify function
// skipped a channel turned off even for these).
//
// One rule for both backends: the notify Edge Function imports this file,
// and so does the demo engine (src/domain/waitlist.ts). No imports of its
// own, so it runs under Deno and in the browser.

export const CRITICAL_EVENTS: readonly string[] = ['offer', 'offer_reminder']

export interface ChannelChoice {
  sms: boolean
  push: boolean
  email: boolean
}

export function channelsFor(event: string, chosen: ChannelChoice, hasMobile: boolean): ChannelChoice {
  const all = CRITICAL_EVENTS.includes(event)
  return { sms: hasMobile && (all || chosen.sms), push: all || chosen.push, email: all || chosen.email }
}
