import { describe, it, expect, beforeEach } from 'vitest'
import { buildSeed } from './seed'
import type { DB } from './types'
import {
  acceptOffer,
  ageGroupFor,
  ageGroupNeeded,
  availabilityByGroup,
  declineOffer,
  expireOffers,
  funderAggregates,
  grantRole,
  saveDaycare,
  saveTemplate,
  removeTemplate,
  searchAudit,
  exportAudit,
  offerDeadlineText,
  childrenWaitingShown,
  revokeRole,
  globalView,
  groupCounts,
  groupStatus,
  openSpotsByGroup,
  lapseHoldingFee,
  makeOffer,
  markIneligible,
  moveEntry,
  nextEligible,
  orderedWaitlist,
  positionOf,
  reapply,
  recentExits,
  recordRequest,
  replayedApplication,
  sameNewChild,
  rerankApplication,
  notifyAgeOuts,
  AGE_OUT_NOTICE,
  renewHoldingFee,
  sweepHoldingFees,
  feeRenewable,
  tierIndexFor,
  alreadyApplying,
  upgradeCriteria,
  withAnswers,
  FEE_NOTICE,
  remindExpiringOffers,
  replaceTiers,
  TIERS_CHANGED,
  DAYCARE_CHANGED,
  TEMPLATE_CHANGED,
  DAYCARE_NOTICE,
  suppressSmall,
  waitlistBand,
  withdraw,
} from './waitlist'

const NOW = new Date('2026-07-13T12:00:00Z').getTime()
const nowIso = new Date(NOW).toISOString()
const DAY = 86400000

let db: DB
beforeEach(() => {
  db = buildSeed(NOW)
})

describe('age groups (§4.2.7)', () => {
  it('derives age group from DOB, not a stored value', () => {
    expect(ageGroupFor('2026-01-13', nowIso)).toBe('infant')
    expect(ageGroupFor('2024-06-13', nowIso)).toBe('toddler')
    expect(ageGroupFor('2022-01-13', nowIso)).toBe('preschool')
  })

  it('counts whole months like PostgreSQL age(), so both backends agree at boundaries', () => {
    // 17 months 21 days: still an infant until the 20th.
    expect(ageGroupFor('2025-05-20', '2026-11-10T12:00:00Z')).toBe('infant')
    expect(ageGroupFor('2025-05-20', '2026-11-20T12:00:00Z')).toBe('toddler')
    expect(ageGroupFor('2023-07-14', nowIso)).toBe('toddler') // 35 months 29 days
  })

  it('a waiting child needs the group they will be in on their desired start date', () => {
    const child = { dob: '2025-05-13', desiredStartDate: '2027-01-13' } // 14 months now, 20 at start
    expect(ageGroupFor(child.dob, nowIso)).toBe('infant')
    expect(ageGroupNeeded(child, nowIso)).toBe('toddler')
    // Once the start date has passed, it's today's age that counts.
    expect(ageGroupNeeded({ ...child, desiredStartDate: '2026-01-01' }, nowIso)).toBe('infant')
  })

  it("counts today by the date in Iqaluit, not UTC (same as SQL's app.today())", () => {
    const child = { dob: '2023-12-13', desiredStartDate: '2026-01-01' }
    // 03:49 UTC on 13 December is still the 12th in Iqaluit: 35 months 30 days.
    expect(ageGroupNeeded(child, '2026-12-13T03:49:00Z')).toBe('toddler')
    expect(ageGroupNeeded(child, '2026-12-13T05:01:00Z')).toBe('preschool')
  })
})

describe('availability by age group (Will, 2026-12-11)', () => {
  it('derives a status per group from open spots vs. children waiting', () => {
    // Seed: Tundra preschool has 3 open spots and 1 child waiting.
    expect(availabilityByGroup(db, 'dc_tundra', nowIso)).toEqual({
      infant: 'waitlist',
      toddler: 'waitlist',
      preschool: 'open',
    })
    expect(groupCounts(db, 'dc_tundra', nowIso).preschool).toEqual({ capacity: 12, openSpots: 3, waiting: 1 })
    // Nanuq has no infant room.
    expect(availabilityByGroup(db, 'dc_nanuq', nowIso).infant).toBe('not_offered')
  })

  it('is open only while spots outnumber the children already waiting', () => {
    expect(groupStatus({ capacity: 4, openSpots: 2, waiting: 1 })).toBe('open')
    expect(groupStatus({ capacity: 4, openSpots: 2, waiting: 2 })).toBe('waitlist')
    expect(groupStatus({ capacity: 4, openSpots: 0, waiting: 0 })).toBe('waitlist')
    expect(groupStatus({ capacity: 0, openSpots: 0, waiting: 0 })).toBe('not_offered')
  })

  it('an open offer takes a spot and its child stops counting as waiting', () => {
    makeOffer(db, 'we_joanasie_tb', 'u_admin_tundra', nowIso)
    expect(groupCounts(db, 'dc_tundra', nowIso).preschool).toEqual({ capacity: 12, openSpots: 2, waiting: 0 })
    expect(openSpotsByGroup(db, 'dc_tundra', nowIso)).toEqual({ infant: 1, toddler: 1, preschool: 2 })
  })

  it('accepting an offer fills the same group the offer held', () => {
    // Maata: an infant today, a toddler on her desired start date.
    db.children.find((c) => c.id === 'c_maata')!.desiredStartDate = '2027-01-13'
    const before = openSpotsByGroup(db, 'dc_sikusiilaq', nowIso)
    acceptOffer(db, 'off_maata_sk', [], 'u_leah', nowIso)
    expect(openSpotsByGroup(db, 'dc_sikusiilaq', nowIso)).toEqual(before)
    expect(before.toddler).toBe(0) // 8 licensed − 7 enrolled − Maata's offer
  })

  it('lists no manual availability on any daycare', () => {
    for (const d of db.daycares) expect(d).not.toHaveProperty('availability')
  })
})

describe('priority tiers (§4.3)', () => {
  it('orders by tier first, then date added', () => {
    // Aakuluk tiers: sibling → indigenous → general. All seeded applicants
    // are indigenous except Sophie (general), so Sophie sorts last even
    // though her application is oldest at Aakuluk.
    const list = orderedWaitlist(db, 'dc_aakuluk')
    const ids = list.map((e) => e.childId)
    expect(ids[ids.length - 1]).toBe('c_sophie')
    // Within the indigenous tier: Elisapee (150d) < Maata (90d) < Aput (45d) < Joanasie (60d)?
    // No — by dateAdded ascending: Elisapee 150, Maata 90, Joanasie 60, Aput 45.
    expect(ids.slice(0, 4)).toEqual(['c_elisapee', 'c_maata', 'c_joanasie', 'c_aput'])
  })

  it('sibling tier outranks general at Tundra Buds', () => {
    // Tundra tiers: staff_child → sibling → general. Sila (sibling, newest
    // application) must sit above non-sibling children with older entries.
    const ids = orderedWaitlist(db, 'dc_tundra').map((e) => e.childId)
    expect(ids.indexOf('c_sila')).toBeLessThan(ids.indexOf('c_joanasie'))
    expect(ids.indexOf('c_sila')).toBeLessThan(ids.indexOf('c_nuka'))
  })

  it('sibling, staff and neighbourhood count only at the daycare they were answered for (W-1)', () => {
    // Siula works at Aakuluk. Tundra's first tier is children of staff: Aput
    // isn't in it there (he was, as #1, before 2027-01-01).
    const tundra = db.daycares.find((d) => d.id === 'dc_tundra')!
    const aput = db.children.find((c) => c.id === 'c_aput')!
    expect(tundra.tiers[tierIndexFor(tundra, aput)].kind).toBe('general')
    expect(orderedWaitlist(db, 'dc_tundra')[0].childId).not.toBe('c_aput')
    // The same answer given for Tundra puts him there.
    aput.criteria.staffChild = ['dc_aakuluk', 'dc_tundra']
    expect(tundra.tiers[tierIndexFor(tundra, aput)].kind).toBe('staff_child')
    // Nuka lives in Apex: Sikusiilaq's neighbourhood tier, no one else's.
    const siku = db.daycares.find((d) => d.id === 'dc_sikusiilaq')!
    const nuka = db.children.find((c) => c.id === 'c_nuka')!
    expect(siku.tiers[tierIndexFor(siku, nuka)].kind).toBe('indigenous') // Sikusiilaq puts Inuit members before Apex residents
    nuka.criteria.indigenous = false
    expect(siku.tiers[tierIndexFor(siku, nuka)].kind).toBe('neighbourhood')
    nuka.criteria.neighbourhood = ['dc_tundra']
    expect(siku.tiers[tierIndexFor(siku, nuka)].kind).not.toBe('neighbourhood')
    // Community membership is about the child: it counts everywhere.
    nuka.criteria.indigenous = true
    expect(siku.tiers[tierIndexFor(siku, nuka)].kind).toBe('indigenous')
  })

  it('answers for some daycares leave the others alone, and ignore daycares not asked about (W-1)', () => {
    const old = { indigenous: true, sibling: ['a', 'b'], staffChild: ['a'], neighbourhood: [] }
    const next = withAnswers(old, { sibling: ['c'], staffChild: [], neighbourhood: ['b', 'z'] }, ['b', 'c'])
    expect(next).toEqual({ indigenous: true, sibling: ['a', 'c'], staffChild: ['a'], neighbourhood: ['b'] })
  })

  it('demo data saved before 2027-01-01 keeps its order: a yes counts at every daycare the child has a place at', () => {
    const aput = db.children.find((c) => c.id === 'c_aput')!
    ;(aput as unknown as { criteria: Record<string, unknown> }).criteria = { indigenous: true, staffChild: true, sibling: false }
    expect(upgradeCriteria(db)).toBe(1)
    expect(aput.criteria).toEqual({ indigenous: true, sibling: [], staffChild: ['dc_aakuluk', 'dc_tundra'], neighbourhood: [] })
    expect(upgradeCriteria(db)).toBe(0)
  })

  it('manual reordering stays within a tier and is audited', () => {
    const before = orderedWaitlist(db, 'dc_aakuluk').map((e) => e.childId)
    const maataEntry = db.entries.find((e) => e.id === 'we_maata_aa')!
    moveEntry(db, 'dc_aakuluk', maataEntry.id, -1, 'u_admin_aakuluk', nowIso)
    const after = orderedWaitlist(db, 'dc_aakuluk').map((e) => e.childId)
    expect(after.indexOf('c_maata')).toBe(before.indexOf('c_maata') - 1)
    expect(db.audit[0].action).toBe('waitlist.reordered')
    // Sophie (general tier, last) cannot be moved up across the tier boundary.
    const sophieEntry = db.entries.find((e) => e.id === 'we_sophie_aa')!
    const beforeSophie = orderedWaitlist(db, 'dc_aakuluk').map((e) => e.childId)
    moveEntry(db, 'dc_aakuluk', sophieEntry.id, -1, 'u_admin_aakuluk', nowIso)
    expect(orderedWaitlist(db, 'dc_aakuluk').map((e) => e.childId)).toEqual(beforeSophie)
  })
})

describe('offers (§4.2.3)', () => {
  it('computes expiry server-side from the configured window', () => {
    const entry = nextEligible(db, 'dc_aakuluk')!
    const offer = makeOffer(db, entry.id, 'u_admin_aakuluk', nowIso)
    const days = (new Date(offer.expiresAt).getTime() - NOW) / 86400000
    expect(days).toBe(db.settings.offerWindowDays)
  })

  it('skips children who already hold an open offer from this daycare', () => {
    const first = nextEligible(db, 'dc_aakuluk')!
    makeOffer(db, first.id, 'u_admin_aakuluk', nowIso)
    const second = nextEligible(db, 'dc_aakuluk')!
    expect(second.childId).not.toBe(first.childId)
  })

  it('expiry sweep expires overdue offers only', () => {
    const later = new Date(NOW + 6 * 86400000).toISOString()
    expect(expireOffers(db, later)).toBe(1)
    expect(db.offers.find((o) => o.id === 'off_maata_sk')!.status).toBe('expired')
  })
})

describe('declined and unanswered offers (Will, 2026-12-17)', () => {
  const later = new Date(NOW + 6 * 86400000).toISOString() // after off_maata_sk expires
  const entry = (id: string) => db.entries.find((e) => e.id === id)!
  const lastNotification = (userId: string) => db.notifications.find((n) => n.userId === userId)!

  it('declining takes the child off that daycare’s list only', () => {
    declineOffer(db, 'off_maata_sk', 'u_leah', nowIso)
    expect(positionOf(db, 'dc_sikusiilaq', 'c_maata')).toBeNull()
    expect(entry('we_maata_sk').status).toBe('released')
    expect(positionOf(db, 'dc_aakuluk', 'c_maata')).not.toBeNull()
    expect(positionOf(db, 'dc_tundra', 'c_maata')).not.toBeNull()
    expect(db.applications.find((a) => a.id === 'app_maata')!.status).toBe('pending')
    expect(nextEligible(db, 'dc_sikusiilaq')?.childId).not.toBe('c_maata')
  })

  it('declining the last list closes the application', () => {
    const offer = makeOffer(db, 'we_elisapee_aa', 'u_admin_aakuluk', nowIso) // Aakuluk is her only list
    declineOffer(db, offer.id, 'u_dora', nowIso)
    expect(db.applications.find((a) => a.id === 'app_elisapee')!.status).toBe('withdrawn')
  })

  it('a first unanswered offer passes the child over once and keeps their place', () => {
    const before = positionOf(db, 'dc_sikusiilaq', 'c_maata')
    expireOffers(db, later)
    expect(entry('we_maata_sk').status).toBe('active')
    expect(entry('we_maata_sk').skipNextOffer).toBe(true)
    expect(positionOf(db, 'dc_sikusiilaq', 'c_maata')).toBe(before)
    expect(lastNotification('u_leah').event).toBe('offer_expired')
    expect(lastNotification('u_leah').body).toMatch(/keeps their place/)
  })

  it('Will’s example: the refill goes to the next child, then the skipped child is offered again', () => {
    // Seed: Elisapee (#1 at Aakuluk) didn't answer Aakuluk's offer.
    const refill = nextEligible(db, 'dc_aakuluk')!
    expect(refill.childId).toBe('c_maata')
    makeOffer(db, refill.id, 'u_admin_aakuluk', nowIso)
    expect(entry('we_elisapee_aa').skipNextOffer).toBe(false)
    expect(nextEligible(db, 'dc_aakuluk')!.childId).toBe('c_elisapee')
    expect(positionOf(db, 'dc_aakuluk', 'c_elisapee')).toBe(1)
  })

  it('a second unanswered offer from the same daycare counts as a decline', () => {
    const second = makeOffer(db, 'we_elisapee_aa', 'u_admin_aakuluk', nowIso)
    expect(lastNotification('u_dora').body).toMatch(/if this one does too, your child comes off its waitlist/)
    expireOffers(db, new Date(new Date(second.expiresAt).getTime() + 60000).toISOString())
    expect(db.offers.find((o) => o.id === second.id)!.status).toBe('expired')
    expect(entry('we_elisapee_aa').status).toBe('released')
    expect(positionOf(db, 'dc_aakuluk', 'c_elisapee')).toBeNull()
    expect(db.applications.find((a) => a.id === 'app_elisapee')!.status).toBe('withdrawn')
    expect(lastNotification('u_dora').body).toMatch(/off that daycare’s waitlist/)
  })

  it('counts unanswered offers per waitlist place, not per child', () => {
    expireOffers(db, later) // Maata misses Sikusiilaq's offer
    const tundra = makeOffer(db, 'we_maata_tb', 'u_admin_tundra', later)
    expireOffers(db, new Date(new Date(tundra.expiresAt).getTime() + 60000).toISOString())
    // Her first miss at Tundra: passed over there, not removed.
    expect(entry('we_maata_tb').status).toBe('active')
    expect(entry('we_maata_tb').skipNextOffer).toBe(true)
    expect(entry('we_maata_sk').status).toBe('active')
  })

  it('offers the spot to the skipped child again when nobody else is eligible', () => {
    for (const e of orderedWaitlist(db, 'dc_aakuluk')) {
      if (e.childId !== 'c_elisapee') markIneligible(db, e.id, 'test', 'u_admin_aakuluk', nowIso)
    }
    expect(nextEligible(db, 'dc_aakuluk')!.childId).toBe('c_elisapee')
  })

  it('next eligible per age group: a spot in one room goes to the next child for that room', () => {
    // Aakuluk, Inuit tier first: Elisapee (infant, passed over), Maata (infant),
    // Joanasie (preschool), Aput (toddler); then Sophie (toddler), general tier.
    expect(nextEligible(db, 'dc_aakuluk', 'infant', nowIso)!.childId).toBe('c_maata')
    expect(nextEligible(db, 'dc_aakuluk', 'toddler', nowIso)!.childId).toBe('c_aput')
    expect(nextEligible(db, 'dc_aakuluk', 'preschool', nowIso)!.childId).toBe('c_joanasie')
  })

  it('an offer in another age group leaves a passed-over child passed over', () => {
    makeOffer(db, 'we_aput_aa', 'u_admin_aakuluk', nowIso) // a toddler spot
    expect(entry('we_elisapee_aa').skipNextOffer).toBe(true)
    expect(nextEligible(db, 'dc_aakuluk', 'infant', nowIso)!.childId).toBe('c_maata')
    makeOffer(db, 'we_maata_aa', 'u_admin_aakuluk', nowIso) // the infant refill
    expect(entry('we_elisapee_aa').skipNextOffer).toBe(false)
  })

  it('with nobody else needing that age group, the passed-over child is offered again', () => {
    markIneligible(db, 'we_maata_aa', 'test', 'u_admin_aakuluk', nowIso)
    expect(nextEligible(db, 'dc_aakuluk', 'infant', nowIso)!.childId).toBe('c_elisapee')
    expect(nextEligible(db, 'dc_aakuluk', 'toddler', nowIso)!.childId).toBe('c_aput')
  })

  it('a passed-over child still counts as waiting for availability', () => {
    const withSkip = groupCounts(db, 'dc_aakuluk', nowIso)
    entry('we_elisapee_aa').skipNextOffer = false
    expect(groupCounts(db, 'dc_aakuluk', nowIso)).toEqual(withSkip)
  })
})

describe('acceptance cascade (§4.2.3–4.2.5)', () => {
  it('accepting a rank-2 offer releases lower ranks, keeps retained higher ranks with a fee', () => {
    // Maata: aakuluk(1), sikusiilaq(2, offered), tundra(3). Retain aakuluk.
    const res = acceptOffer(db, 'off_maata_sk', ['we_maata_aa'], 'u_leah', nowIso)
    expect(res.enrolledDaycareId).toBe('dc_sikusiilaq')
    expect(res.releasedBelow).toBe(1) // tundra
    expect(res.retainedAbove).toBe(1) // aakuluk
    expect(res.holdingFeeCharged).toBe(true)
    expect(positionOf(db, 'dc_tundra', 'c_maata')).toBeNull()
    expect(positionOf(db, 'dc_aakuluk', 'c_maata')).not.toBeNull()
    expect(db.enrolments.some((e) => e.childId === 'c_maata' && e.daycareId === 'dc_sikusiilaq' && e.status === 'active')).toBe(true)
  })

  it('accepting without retaining releases every other list and charges no fee', () => {
    const res = acceptOffer(db, 'off_maata_sk', [], 'u_leah', nowIso)
    expect(res.retainedAbove).toBe(0)
    expect(res.holdingFeeCharged).toBe(false)
    expect(positionOf(db, 'dc_aakuluk', 'c_maata')).toBeNull()
    expect(db.holdingFees).toHaveLength(0)
  })

  it('accepting the 1st choice needs no holding fee and ends the application', () => {
    const entry = db.entries.find((e) => e.id === 'we_joanasie_tb')! // rank 1
    const offer = makeOffer(db, entry.id, 'u_admin_tundra', nowIso)
    const res = acceptOffer(db, offer.id, [], 'u_leah', nowIso)
    expect(res.holdingFeeCharged).toBe(false)
    expect(positionOf(db, 'dc_aakuluk', 'c_joanasie')).toBeNull()
    expect(db.applications.find((a) => a.id === 'app_joanasie')!.status).toBe('enrolled')
  })

  it('seamless transition: accepting a retained higher-ranked spot later releases the current enrolment', () => {
    acceptOffer(db, 'off_maata_sk', ['we_maata_aa'], 'u_leah', nowIso)
    const offer2 = makeOffer(db, 'we_maata_aa', 'u_admin_aakuluk', nowIso)
    acceptOffer(db, offer2.id, [], 'u_leah', nowIso)
    const active = db.enrolments.filter((e) => e.childId === 'c_maata' && e.status === 'active')
    expect(active).toHaveLength(1)
    expect(active[0].daycareId).toBe('dc_aakuluk')
    // Sikusiilaq's list advanced with no reason attached (§5).
    expect(db.enrolments.find((e) => e.childId === 'c_maata' && e.daycareId === 'dc_sikusiilaq')!.status).toBe('ended')
  })

  it('accepting supersedes open offers from lower-ranked daycares (§4.2.5)', () => {
    // Give Maata a second open offer from tundra (rank 3), then accept sikusiilaq (rank 2).
    const offer3 = makeOffer(db, 'we_maata_tb', 'u_admin_tundra', nowIso)
    acceptOffer(db, 'off_maata_sk', [], 'u_leah', nowIso)
    expect(db.offers.find((o) => o.id === offer3.id)!.status).toBe('superseded')
  })

  it('a lapsed offer cannot be accepted', () => {
    const later = new Date(NOW + 8 * 86400000).toISOString()
    expect(() => acceptOffer(db, 'off_maata_sk', [], 'u_leah', later)).toThrow(/expired/)
  })
})

describe('withdrawal (§4.2.6)', () => {
  it('withdrawing everywhere releases entries, cancels offers, and closes the application', () => {
    withdraw(db, 'app_maata', null, 'u_leah', nowIso)
    expect(db.entries.filter((e) => e.applicationId === 'app_maata' && e.status === 'active')).toHaveLength(0)
    expect(db.offers.find((o) => o.id === 'off_maata_sk')!.status).toBe('superseded')
    expect(db.applications.find((a) => a.id === 'app_maata')!.status).toBe('withdrawn')
  })

  it('withdrawing from one daycare leaves the rest standing', () => {
    withdraw(db, 'app_maata', ['dc_tundra'], 'u_leah', nowIso)
    expect(positionOf(db, 'dc_tundra', 'c_maata')).toBeNull()
    expect(positionOf(db, 'dc_aakuluk', 'c_maata')).not.toBeNull()
    expect(db.applications.find((a) => a.id === 'app_maata')!.status).toBe('pending')
  })
})

describe('holding fee lapse (§4.2.4)', () => {
  it('lapsing releases the retained entries', () => {
    acceptOffer(db, 'off_maata_sk', ['we_maata_aa'], 'u_leah', nowIso)
    const rec = db.holdingFees[0]
    lapseHoldingFee(db, rec.id, 'system', nowIso)
    expect(positionOf(db, 'dc_aakuluk', 'c_maata')).toBeNull()
    expect(rec.status).toBe('lapsed')
  })
})

describe('holding fee year, renewal and grace (§4.2.4, 00033)', () => {
  // Maata: Aakuluk (1), Sikusiilaq (2, offered), Tundra (3). Accepting
  // Sikusiilaq and keeping Aakuluk starts a fee year (grace 7 days).
  let END = 0
  const at = (ms: number) => new Date(ms).toISOString()
  const fee = () => db.holdingFees[0]
  const leahGot = (event: string) => db.notifications.filter((n) => n.userId === 'u_leah' && n.event === event)
  beforeEach(() => {
    acceptOffer(db, 'off_maata_sk', ['we_maata_aa'], 'u_leah', nowIso)
    END = new Date(fee().termEnd).getTime()
  })

  it('can be renewed in the last 30 days and the grace period, not before or after', () => {
    const f = fee()
    expect(feeRenewable(f, 7, at(END - 30 * DAY - 1))).toBe(false)
    expect(feeRenewable(f, 7, at(END - 30 * DAY))).toBe(true)
    expect(feeRenewable({ ...f, status: 'due' }, 7, at(END + 7 * DAY - 1))).toBe(true)
    expect(feeRenewable({ ...f, status: 'due' }, 7, at(END + 7 * DAY))).toBe(false)
    expect(feeRenewable({ ...f, status: 'lapsed' }, 7, at(END))).toBe(false)
  })

  it('reminds once in the last 30 days, then is due at the end of the year, with the deadline', () => {
    expect(sweepHoldingFees(db, at(END - 30 * DAY - 1))).toBe(0)
    expect(sweepHoldingFees(db, at(END - 30 * DAY))).toBe(1)
    expect(leahGot('fee_renewal').map((n) => n.body)).toEqual([FEE_NOTICE.renewal(fee().termEnd)])
    expect(leahGot('fee_renewal')[0].body).toMatch(/^Your holding fee is due for renewal\. Renew it by \w{3} \d{1,2} \w{3} at \d{1,2}:\d{2} [ap]\.m\. to keep/)
    expect(sweepHoldingFees(db, at(END - 10 * DAY))).toBe(0)
    expect(sweepHoldingFees(db, at(END))).toBe(1)
    expect(fee().status).toBe('due')
    expect(leahGot('fee_due').map((n) => n.body)).toEqual([FEE_NOTICE.due(at(END + 7 * DAY))])
    expect(positionOf(db, 'dc_aakuluk', 'c_maata')).not.toBeNull()
    expect(sweepHoldingFees(db, at(END + 3 * DAY))).toBe(0)
    for (const n of db.notifications.filter((n) => n.event.startsWith('fee_'))) expect(n.body).not.toMatch(/Maata|Aakuluk|Sikusiilaq/)
  })

  it('lapses once the grace period is over: the kept place is released and the family told, the daycare not', () => {
    sweepHoldingFees(db, at(END))
    expect(sweepHoldingFees(db, at(END + 7 * DAY - 1))).toBe(0)
    expect(positionOf(db, 'dc_aakuluk', 'c_maata')).not.toBeNull()
    const adminBefore = db.notifications.filter((n) => n.userId === 'u_admin_aakuluk').length
    expect(sweepHoldingFees(db, at(END + 7 * DAY))).toBe(1)
    expect(fee().status).toBe('lapsed')
    expect(positionOf(db, 'dc_aakuluk', 'c_maata')).toBeNull()
    expect(leahGot('fee_lapsed').map((n) => n.body)).toEqual([FEE_NOTICE.lapsed])
    expect(db.audit[0]).toMatchObject({ actor: 'system', action: 'holdingFee.lapsed' })
    expect(db.notifications.filter((n) => n.userId === 'u_admin_aakuluk')).toHaveLength(adminBefore)
  })

  it('renewing adds a year to the old end, early or late, and resets the reminder', () => {
    expect(() => renewHoldingFee(db, fee().id, 'u_leah', at(END - 31 * DAY))).toThrow(/too early/)
    sweepHoldingFees(db, at(END - 20 * DAY))
    expect(fee().remindedAt).toBeDefined()
    renewHoldingFee(db, fee().id, 'u_leah', at(END - 10 * DAY))
    expect(fee()).toMatchObject({ status: 'paid', termStart: at(END), termEnd: at(END + 365 * DAY), remindedAt: undefined })
    expect(db.audit[0]).toMatchObject({ actor: 'u_leah', action: 'holdingFee.renewed' })

    db = buildSeed(NOW)
    acceptOffer(db, 'off_maata_sk', ['we_maata_aa'], 'u_leah', nowIso)
    sweepHoldingFees(db, at(END)) // due
    renewHoldingFee(db, fee().id, 'u_leah', at(END + 5 * DAY))
    expect(fee()).toMatchObject({ status: 'paid', termEnd: at(END + 365 * DAY) })
    expect(sweepHoldingFees(db, at(END + 8 * DAY))).toBe(0)
    expect(positionOf(db, 'dc_aakuluk', 'c_maata')).not.toBeNull()
  })

  it('can’t be renewed once the grace period is over, even before the sweep', () => {
    expect(() => renewHoldingFee(db, fee().id, 'u_leah', at(END + 7 * DAY))).toThrow(/grace period/)
    sweepHoldingFees(db, at(END + 7 * DAY))
    expect(() => renewHoldingFee(db, fee().id, 'u_leah', at(END + 7 * DAY))).toThrow(/has ended/)
  })

  it('a fee that keeps no place isn’t renewed or announced, and lapses quietly', () => {
    withdraw(db, 'app_maata', ['dc_aakuluk'], 'u_leah', nowIso)
    expect(sweepHoldingFees(db, at(END - 30 * DAY))).toBe(0)
    expect(() => renewHoldingFee(db, fee().id, 'u_leah', at(END - 10 * DAY))).toThrow(/keeps no waitlist/)
    sweepHoldingFees(db, at(END))
    sweepHoldingFees(db, at(END + 7 * DAY))
    expect(fee().status).toBe('lapsed')
    expect(db.notifications.filter((n) => n.event.startsWith('fee_'))).toHaveLength(0)
  })

  it('accepting another offer in the grace period starts a new paid year on the same record', () => {
    // Start instead from Tundra (3rd choice), keeping Aakuluk and Sikusiilaq,
    // so a Sikusiilaq offer can come in during the grace period.
    db = buildSeed(NOW)
    const tundra = makeOffer(db, 'we_maata_tb', 'u_admin_tundra', nowIso)
    acceptOffer(db, tundra.id, ['we_maata_aa', 'we_maata_sk'], 'u_leah', nowIso)
    expireOffers(db, at(NOW + 6 * DAY)) // the seed's Sikusiilaq offer goes unanswered
    END = new Date(fee().termEnd).getTime()
    sweepHoldingFees(db, at(END)) // due
    const sk = makeOffer(db, 'we_maata_sk', 'u_admin_sikusiilaq', at(END + 2 * DAY))
    const res = acceptOffer(db, sk.id, ['we_maata_aa'], 'u_leah', at(END + 2 * DAY))
    expect(res.holdingFeeCharged).toBe(true)
    expect(db.holdingFees).toHaveLength(1)
    expect(fee()).toMatchObject({ status: 'paid', termStart: at(END + 2 * DAY), termEnd: at(END + 367 * DAY), retainedEntryIds: ['we_maata_aa'] })
    expect(sweepHoldingFees(db, at(END + 8 * DAY))).toBe(0)
    expect(positionOf(db, 'dc_aakuluk', 'c_maata')).not.toBeNull()
  })
})

describe('age-out notices (§4.2.7, 00034)', () => {
  // NOW is 13 Jul 2026. Maata's Aakuluk place was added 90 days earlier
  // (14 Apr), when, born 1 Jan 2025, she was an infant; now she's a toddler.
  const leahGot = () => db.notifications.filter((n) => n.userId === 'u_leah' && n.event === 'age_out')
  const place = (id: string) => db.entries.find((e) => e.id === id)!
  beforeEach(() => {
    Object.assign(db.children.find((c) => c.id === 'c_maata')!, { dob: '2025-01-01', desiredStartDate: '2025-06-01' })
  })

  it('tells the family once when the child moves into a group a daycare on their list doesn’t take', () => {
    expect(ageGroupNeeded(db.children.find((c) => c.id === 'c_maata')!, place('we_maata_aa').dateAdded)).toBe('infant')
    expect(ageGroupNeeded(db.children.find((c) => c.id === 'c_maata')!, nowIso)).toBe('toddler')
    notifyAgeOuts(db, nowIso)
    expect(leahGot()).toHaveLength(0) // every daycare on her list takes toddlers
    db.daycares.find((d) => d.id === 'dc_aakuluk')!.capacity.toddler = 0
    notifyAgeOuts(db, nowIso)
    expect(leahGot().map((n) => n.body)).toEqual([AGE_OUT_NOTICE.one])
    expect(leahGot()[0].body).not.toMatch(/Maata|Aakuluk/)
    expect(place('we_maata_aa').ageOutNoticeAt).toBe(nowIso)
    expect(positionOf(db, 'dc_aakuluk', 'c_maata')).not.toBeNull() // the place is kept
    notifyAgeOuts(db, new Date(NOW + 86400000).toISOString())
    expect(leahGot()).toHaveLength(1)
  })

  it('sends one notice for several daycares at once', () => {
    db.daycares.find((d) => d.id === 'dc_aakuluk')!.capacity.toddler = 0
    db.daycares.find((d) => d.id === 'dc_tundra')!.capacity.toddler = 0
    notifyAgeOuts(db, nowIso)
    expect(leahGot().map((n) => n.body)).toEqual([AGE_OUT_NOTICE.several(2)])
  })

  it('stays quiet for a daycare that already didn’t take the child’s group when the place was added, or a place left', () => {
    // Born 1 Sep 2024: already a toddler on 14 Apr 2026.
    db.children.find((c) => c.id === 'c_maata')!.dob = '2024-09-01'
    db.daycares.find((d) => d.id === 'dc_aakuluk')!.capacity.toddler = 0
    notifyAgeOuts(db, nowIso)
    expect(leahGot()).toHaveLength(0)

    db = buildSeed(NOW)
    Object.assign(db.children.find((c) => c.id === 'c_maata')!, { dob: '2025-01-01', desiredStartDate: '2025-06-01' })
    db.daycares.find((d) => d.id === 'dc_aakuluk')!.capacity.toddler = 0
    withdraw(db, 'app_maata', ['dc_aakuluk'], 'u_leah', nowIso)
    notifyAgeOuts(db, nowIso)
    expect(leahGot()).toHaveLength(0)
  })
})

describe('admin ops & views', () => {
  it('marking ineligible removes the child from the ordered list with an audited reason', () => {
    markIneligible(db, 'we_sophie_aa', 'Outside licensed age range at intake', 'u_admin_aakuluk', nowIso)
    expect(positionOf(db, 'dc_aakuluk', 'c_sophie')).toBeNull()
    expect(db.audit[0].action).toBe('entry.ineligible')
    // Sophie is still on Sikusiilaq's list, so her application stays open.
    expect(db.applications.find((a) => a.id === 'app_sophie')!.status).toBe('pending')
  })

  it('marking the last list ineligible closes the application, like a decline', () => {
    markIneligible(db, 'we_sila_tb', 'Outside our catchment', 'u_admin_tundra', nowIso)
    expect(db.applications.find((a) => a.id === 'app_sila')!.status).toBe('withdrawn')
  })

  it('an enrolled child keeps their enrolment when a retained list marks them ineligible', () => {
    acceptOffer(db, 'off_maata_sk', ['we_maata_aa'], 'u_leah', nowIso)
    markIneligible(db, 'we_maata_aa', 'Outside our catchment', 'u_admin_aakuluk', nowIso)
    expect(db.applications.find((a) => a.id === 'app_maata')!.status).toBe('enrolled')
  })

  it('only a place still on the list can be marked ineligible', () => {
    withdraw(db, 'app_sophie', ['dc_aakuluk'], 'u_marc', nowIso)
    expect(() => markIneligible(db, 'we_sophie_aa', 'x', 'u_admin_aakuluk', nowIso)).toThrow('entry not active')
    expect(db.entries.find((e) => e.id === 'we_sophie_aa')!.status).toBe('released')
  })

  it('global view sums children ahead and open spots across ranked daycares (§4.2.2)', () => {
    const view = globalView(db, 'app_maata', nowIso)
    expect(view.perDaycare).toHaveLength(3)
    expect(view.perDaycare[0].rank).toBe(1)
    const ahead = view.perDaycare.reduce((s, p) => s + ((p.position ?? 1) - 1), 0)
    expect(view.totalAhead).toBe(ahead)
  })

  it('suppresses small cells in funder aggregates (§4.8)', () => {
    expect(suppressSmall(3)).toBe('<5')
    expect(suppressSmall(0)).toBe('0')
    expect(suppressSmall(12)).toBe('12')
  })
})

describe('re-rank and re-apply (§4.2.1(5), persona review #4)', () => {
  const entryOf = (app: string, dc: string) => db.entries.find((e) => e.applicationId === app && e.daycareId === dc)!

  it('re-ranking reorders without touching dates, and a new daycare starts today', () => {
    const before = entryOf('app_maata', 'dc_tundra').dateAdded
    const later = '2026-07-20T12:00:00.000Z'
    rerankApplication(db, 'app_maata', ['dc_tundra', 'dc_nanuq', 'dc_aakuluk', 'dc_sikusiilaq'], 'u_leah', later)
    expect(entryOf('app_maata', 'dc_tundra').rank).toBe(1)
    expect(entryOf('app_maata', 'dc_tundra').dateAdded).toBe(before)
    expect(entryOf('app_maata', 'dc_aakuluk').rank).toBe(3)
    expect(entryOf('app_maata', 'dc_nanuq')).toMatchObject({ rank: 2, dateAdded: later, status: 'active' })
    // Her place on each list is the same: daycares never see rank.
    expect(positionOf(db, 'dc_aakuluk', 'c_maata')).toBe(2)
    expect(db.audit[0].action).toBe('application.reranked')
  })

  it('re-ranking can’t drop a list, repeat one, bring back one left, or touch a closed application', () => {
    expect(() => rerankApplication(db, 'app_maata', ['dc_aakuluk', 'dc_tundra'], 'u_leah', nowIso)).toThrow('stay ranked')
    expect(() => rerankApplication(db, 'app_maata', ['dc_aakuluk', 'dc_aakuluk', 'dc_sikusiilaq', 'dc_tundra'], 'u_leah', nowIso)).toThrow('once')
    withdraw(db, 'app_maata', ['dc_tundra'], 'u_leah', nowIso)
    expect(() => rerankApplication(db, 'app_maata', ['dc_aakuluk', 'dc_sikusiilaq', 'dc_tundra'], 'u_leah', nowIso)).toThrow('already left')
    // The place left sorts after the ranked ones.
    rerankApplication(db, 'app_maata', ['dc_sikusiilaq', 'dc_aakuluk'], 'u_leah', nowIso)
    expect(entryOf('app_maata', 'dc_tundra').rank).toBe(3)
    withdraw(db, 'app_maata', null, 'u_leah', nowIso)
    expect(() => rerankApplication(db, 'app_maata', ['dc_aakuluk'], 'u_leah', nowIso)).toThrow('not open')
  })

  it('applying again reuses the child, starts every place today, and leaves the closed application alone', () => {
    withdraw(db, 'app_sila', null, 'u_ben', nowIso)
    const later = '2026-07-20T12:00:00.000Z'
    const appId = reapply(db, 'c_sila', { desiredStartDate: '2027-01-04', criteria: { sibling: ['dc_nanuq', 'dc_aakuluk'] }, formData: { notes: 'x' }, rankedDaycareIds: ['dc_tundra', 'dc_nanuq'] }, 'u_ben', later)
    expect(db.children.filter((c) => c.parentUserId === 'u_ben')).toHaveLength(2) // no new child record
    expect(db.applications.find((a) => a.id === appId)!.status).toBe('pending')
    expect(entryOf(appId, 'dc_tundra')).toMatchObject({ rank: 1, dateAdded: later, status: 'active' })
    expect(entryOf('app_sila', 'dc_tundra').status).toBe('released')
    expect(db.applications.find((a) => a.id === 'app_sila')!.status).toBe('withdrawn')
    expect(db.children.find((c) => c.id === 'c_sila')!.desiredStartDate).toBe('2027-01-04')
    expect(positionOf(db, 'dc_tundra', 'c_sila')).not.toBeNull()
    // New answers for the daycares ranked now: no longer a sibling at Tundra,
    // one at Nanuq; Aakuluk wasn't ranked, so its tick is ignored (W-1).
    expect(db.children.find((c) => c.id === 'c_sila')!.criteria.sibling).toEqual(['dc_nanuq'])
  })

  it('a child already applying or with a spot is found by name and birthday, so no second record is made (W-3)', () => {
    const maata = db.children.find((c) => c.id === 'c_maata')!
    expect(alreadyApplying(db, 'u_leah', '  maata QANATSIAQ ', maata.dob)).toBe('open')
    expect(alreadyApplying(db, 'u_leah', 'Maata Qanatsiaq', '2020-01-01')).toBeNull()
    expect(alreadyApplying(db, 'u_marc', 'Maata Qanatsiaq', maata.dob)).toBeNull()
    const taqqiq = db.children.find((c) => c.id === 'c_taqqiq')!
    expect(alreadyApplying(db, 'u_ben', 'Taqqiq Kilabuk', taqqiq.dob)).toBe('enrolled')
    // Closed: typing them again is allowed (the page offers "apply again").
    withdraw(db, 'app_maata', null, 'u_leah', nowIso)
    expect(alreadyApplying(db, 'u_leah', 'Maata Qanatsiaq', maata.dob)).toBeNull()
  })

  it('applying again is refused while another record for the same child is applying (00052)', () => {
    // Maata typed in again as a new child while her first record was closed.
    withdraw(db, 'app_maata', null, 'u_leah', nowIso)
    const maata = db.children.find((c) => c.id === 'c_maata')!
    db.children.push({ ...maata, id: 'c_maata2', criteria: {}, formData: {} })
    db.applications.push({ id: 'app_maata2', childId: 'c_maata2', submittedAt: nowIso, status: 'pending', rankedDaycareIds: ['dc_aakuluk'] })
    const input = { desiredStartDate: '2027-01-04', criteria: {}, formData: {}, rankedDaycareIds: ['dc_aakuluk'] }
    expect(() => reapply(db, 'c_maata', input, 'u_leah', nowIso)).toThrow('already has an open application')
    db.applications.find((a) => a.id === 'app_maata2')!.status = 'withdrawn'
    expect(reapply(db, 'c_maata', input, 'u_leah', nowIso)).toBeTruthy()
  })

  it('applying again for a child with a spot says what SQL says (00052)', () => {
    // Her own application enrolled, with the spot: SQL's first check, "open application".
    acceptOffer(db, 'off_maata_sk', [], 'u_leah', nowIso)
    const input = { desiredStartDate: '2027-01-04', criteria: {}, formData: {}, rankedDaycareIds: ['dc_aakuluk'] }
    expect(() => reapply(db, 'c_maata', input, 'u_leah', nowIso)).toThrow('already has an open application')
  })

  it('a daycare added by re-ranking takes the answers given for it; the others keep theirs (W-1)', () => {
    rerankApplication(db, 'app_aput', ['dc_aakuluk', 'dc_tundra', 'dc_nanuq'], 'u_siula', nowIso, {
      staffChild: ['dc_nanuq', 'dc_tundra'],
      sibling: ['dc_nanuq'],
    })
    const aput = db.children.find((c) => c.id === 'c_aput')!
    // Tundra was already ranked: its answer doesn't change here.
    expect(aput.criteria.staffChild).toEqual(['dc_aakuluk', 'dc_nanuq'])
    expect(aput.criteria.sibling).toEqual(['dc_nanuq'])
  })

  it('applying again is refused while the child has an open application or a spot', () => {
    const input = { desiredStartDate: '2027-01-04', criteria: {}, formData: {}, rankedDaycareIds: ['dc_tundra'] }
    expect(() => reapply(db, 'c_maata', input, 'u_leah', nowIso)).toThrow('open application')
    expect(() => reapply(db, 'c_taqqiq', input, 'u_ben', nowIso)).toThrow('enrolled')
    withdraw(db, 'app_sila', null, 'u_ben', nowIso)
    expect(() => reapply(db, 'c_sila', { ...input, rankedDaycareIds: [] }, 'u_ben', nowIso)).toThrow('at least one')
  })

  it('a daycare that marked the child ineligible can’t be added back, by re-ranking or applying again', () => {
    markIneligible(db, 'we_sila_tb', 'Outside our catchment', 'u_admin_tundra', nowIso) // closes app_sila
    const input = { desiredStartDate: '2027-01-04', criteria: {}, formData: {}, rankedDaycareIds: ['dc_nanuq', 'dc_tundra'] }
    expect(() => reapply(db, 'c_sila', input, 'u_ben', nowIso)).toThrow('ineligible')
    const appId = reapply(db, 'c_sila', { ...input, rankedDaycareIds: ['dc_nanuq'] }, 'u_ben', nowIso)
    expect(() => rerankApplication(db, appId, ['dc_nanuq', 'dc_tundra'], 'u_ben', nowIso)).toThrow('ineligible')
  })
})

describe('a submission sent twice makes one application (00041)', () => {
  const KEY = '6f1c2a9e-1d2b-4c3d-8e4f-5a6b7c8d9e0f'

  it('applying again with the same key answers with the first application, even with other answers', () => {
    withdraw(db, 'app_sila', null, 'u_ben', nowIso)
    const input = { desiredStartDate: '2027-01-04', criteria: {}, formData: {}, rankedDaycareIds: ['dc_tundra'], requestKey: KEY }
    const first = reapply(db, 'c_sila', input, 'u_ben', nowIso)
    const counts = () => [db.applications.length, db.entries.length, db.notifications.length, db.audit.length]
    const before = counts()
    expect(reapply(db, 'c_sila', { ...input, rankedDaycareIds: ['dc_nanuq', 'dc_tundra'] }, 'u_ben', nowIso)).toBe(first)
    expect(counts()).toEqual(before) // nothing new: no place, notice or audit entry
    // Without a key, the second is refused as before.
    expect(() => reapply(db, 'c_sila', { ...input, requestKey: undefined }, 'u_ben', nowIso)).toThrow('open application')
  })

  it('a key is one person’s and one child’s', () => {
    recordRequest(db, 'u_leah', KEY, 'app_maata')
    // Leah's key means nothing to Ben.
    expect(replayedApplication(db, 'u_ben', KEY, () => true)).toBeNull()
    // Leah, same key, same child (name ignoring case and spaces, same birthday): Maata's application.
    const maata = db.children.find((c) => c.id === 'c_maata')!
    expect(replayedApplication(db, 'u_leah', KEY, sameNewChild(db, 'u_leah', ` ${maata.name.toUpperCase()} `, maata.dob))).toBe('app_maata')
    // Another name or birthday is another child: refused, not answered with Maata's.
    expect(() => replayedApplication(db, 'u_leah', KEY, sameNewChild(db, 'u_leah', 'Someone Else', maata.dob))).toThrow('request key already used')
    expect(() => replayedApplication(db, 'u_leah', KEY, sameNewChild(db, 'u_leah', maata.name, '2020-01-01'))).toThrow('request key already used')
    // No key, or a new one: nothing to replay.
    expect(replayedApplication(db, 'u_leah', undefined, () => true)).toBeNull()
    expect(replayedApplication(db, 'u_leah', 'f0000000-0000-4000-8000-000000000000', () => true)).toBeNull()
  })

  it('demo data saved before keys existed still works', () => {
    delete db.applicationRequests
    expect(replayedApplication(db, 'u_leah', KEY, () => true)).toBeNull()
    recordRequest(db, 'u_leah', KEY, 'app_maata')
    expect(db.applicationRequests).toEqual([{ userId: 'u_leah', key: KEY, applicationId: 'app_maata' }])
  })
})

describe('daycare admins hear about their own offers and new families (persona review #7)', () => {
  const inbox = (userId: string) => db.notifications.filter((n) => n.userId === userId)
  const latest = (userId: string) => inbox(userId)[0]

  it('a decline notifies the admin, and the waitlist page can say who and when', () => {
    const offer = makeOffer(db, 'we_maata_aa', 'u_admin_aakuluk', nowIso)
    declineOffer(db, offer.id, 'u_leah', nowIso)
    expect(latest('u_admin_aakuluk')).toMatchObject({ event: 'daycare_offer_declined', body: DAYCARE_NOTICE.declined })
    // Newest first; the seed's Tomasi declined 4 days earlier.
    expect(recentExits(db, 'dc_aakuluk', nowIso)[0]).toEqual({ childId: 'c_maata', kind: 'declined', at: nowIso })
    expect(recentExits(db, 'dc_aakuluk', nowIso).map((x) => x.childId)).toEqual(['c_maata', 'c_tomasi'])
    // Staff aren't sent it; the page line is for everyone at the daycare.
    expect(inbox('u_siula').some((n) => n.event.startsWith('daycare_'))).toBe(false)
  })

  it('an acceptance of their own offer is a line and a notification too', () => {
    const offer = makeOffer(db, 'we_maata_aa', 'u_admin_aakuluk', nowIso)
    acceptOffer(db, offer.id, [], 'u_leah', nowIso)
    expect(latest('u_admin_aakuluk').event).toBe('daycare_offer_accepted')
    expect(recentExits(db, 'dc_aakuluk', nowIso)[0]).toMatchObject({ childId: 'c_maata', kind: 'accepted' })
  })

  it('a first miss notifies without naming a reason to leave; a second miss is a line', () => {
    const first = makeOffer(db, 'we_maata_aa', 'u_admin_aakuluk', nowIso)
    expireOffers(db, new Date(new Date(first.expiresAt).getTime() + 60000).toISOString())
    expect(inbox('u_admin_aakuluk').some((n) => n.body === DAYCARE_NOTICE.missedFirst)).toBe(true)
    expect(recentExits(db, 'dc_aakuluk', first.expiresAt).some((x) => x.childId === 'c_maata')).toBe(false)
    // Elisapee already missed one offer (seed): the second takes her off.
    const second = makeOffer(db, 'we_elisapee_aa', 'u_admin_aakuluk', nowIso)
    const after = new Date(new Date(second.expiresAt).getTime() + 60000).toISOString()
    expireOffers(db, after)
    expect(latest('u_admin_aakuluk').body).toBe(DAYCARE_NOTICE.missedSecond)
    expect(recentExits(db, 'dc_aakuluk', after)).toContainEqual({ childId: 'c_elisapee', kind: 'unanswered', at: second.expiresAt })
  })

  it('leaving for any other reason is never a line or a notification', () => {
    const before = inbox('u_admin_aakuluk').length
    const exitsBefore = recentExits(db, 'dc_aakuluk', nowIso)
    withdraw(db, 'app_maata', ['dc_aakuluk'], 'u_leah', nowIso)
    acceptOffer(db, 'off_maata_sk', [], 'u_leah', nowIso) // acceptance elsewhere
    expect(inbox('u_admin_aakuluk').length).toBe(before)
    expect(recentExits(db, 'dc_aakuluk', nowIso)).toEqual(exitsBefore)
  })

  it('a new family on the list notifies its admins, without names', () => {
    withdraw(db, 'app_sila', null, 'u_ben', nowIso)
    reapply(db, 'c_sila', { desiredStartDate: '2027-01-04', criteria: {}, formData: {}, rankedDaycareIds: ['dc_tundra'] }, 'u_ben', nowIso)
    expect(latest('u_admin_tundra')).toMatchObject({ event: 'daycare_new_application', body: DAYCARE_NOTICE.joined })
    expect(inbox('u_staff_tundra')).toHaveLength(0)
    for (const n of db.notifications) expect(n.body).not.toMatch(/Maata|Elisapee|Sila|Tomasi|Qanatsiaq|Kilabuk|Arreak|Aakuluk|Tundra/)
  })
})

describe('public waitlist sizes are banded (persona review #9)', () => {
  it('bands match the SQL function', () => {
    expect([0, 1, 4, 5, 9, 10, 19, 20, 57].map(waitlistBand)).toEqual(['none', 'under5', 'under5', 'from5to9', 'from5to9', 'from10to19', 'from10to19', 'from20', 'from20'])
  })
})

describe('funder headline (UX-11)', () => {
  it('counts each waiting child once, however many lists they are on', () => {
    const agg = funderAggregates(db, nowIso)
    const distinct = new Set(db.entries.filter((e) => e.status === 'active').map((e) => e.childId)).size
    expect(agg.childrenWaiting).toBe(distinct)
    expect(agg.perDaycare.reduce((n, p) => n + p.waitlist, 0)).toBeGreaterThan(agg.childrenWaiting)
  })
})

describe('role grants by IT (§4.9, persona review #6)', () => {
  const grantsOf = (id: string) => db.users.find((u) => u.id === id)!.grants

  it('grants and revokes a daycare role, audited with IDs only', () => {
    grantRole(db, 'u_marc', 'staff', 'dc_tundra', 'u_it1', nowIso)
    expect(grantsOf('u_marc')).toContainEqual({ role: 'staff', daycareId: 'dc_tundra' })
    expect(db.audit[0]).toMatchObject({ action: 'role.granted', detail: 'User u_marc: staff at daycare dc_tundra' })
    revokeRole(db, 'u_marc', 'staff', 'dc_tundra', 'u_it1', nowIso)
    expect(grantsOf('u_marc').some((g) => g.role === 'staff')).toBe(false)
    expect(db.audit[0].action).toBe('role.revoked')
  })

  it('refuses non-IT callers, wrong scopes, parents, duplicates and unknown roles', () => {
    expect(() => grantRole(db, 'u_marc', 'funder', null, 'u_admin_aakuluk', nowIso)).toThrow('IT administrator')
    expect(() => grantRole(db, 'u_marc', 'staff', null, 'u_it1', nowIso)).toThrow('need a daycare')
    expect(() => grantRole(db, 'u_marc', 'funder', 'dc_tundra', 'u_it1', nowIso)).toThrow('need a daycare')
    expect(() => grantRole(db, 'u_marc', 'parent' as never, null, 'u_it1', nowIso)).toThrow('sign up themselves')
    expect(() => grantRole(db, 'u_admin_aakuluk', 'daycare_admin', 'dc_aakuluk', 'u_it1', nowIso)).toThrow('already')
    expect(() => revokeRole(db, 'u_marc', 'funder', null, 'u_it1', nowIso)).toThrow('no such role')
  })

  it('keeps at least two IT administrators and never removes your own', () => {
    expect(() => revokeRole(db, 'u_it1', 'it_admin', null, 'u_it1', nowIso)).toThrow('your own')
    expect(() => revokeRole(db, 'u_it2', 'it_admin', null, 'u_it1', nowIso)).toThrow('at least two')
    grantRole(db, 'u_funder', 'it_admin', null, 'u_it1', nowIso)
    revokeRole(db, 'u_it2', 'it_admin', null, 'u_it1', nowIso)
    expect(grantsOf('u_it2').some((g) => g.role === 'it_admin')).toBe(false)
  })
})

describe('daycare onboarding by IT (§4.9, persona review #6)', () => {
  const profile = {
    name: '  Qimmiq Childcare ', description: 'New centre', address: '1 Road', phone: '', email: '', hours: '', fees: '',
    languages: ['English', ' Inuktitut ', ''], photoEmoji: '', capacity: { infant: 0, toddler: 8, preschool: 12 },
  }

  it('creates a daycare with a catch-all tier, then updates it without touching its rules', () => {
    const id = saveDaycare(db, null, profile, 'u_it1', nowIso)
    const d = db.daycares.find((x) => x.id === id)!
    expect(d).toMatchObject({ name: 'Qimmiq Childcare', languages: ['English', 'Inuktitut'], photoEmoji: '🏠', capacity: { infant: 0, toddler: 8, preschool: 12 } })
    expect(d.tiers.map((t) => t.kind)).toEqual(['general'])
    expect(db.audit[0].action).toBe('daycare.created')
    d.tiers.unshift({ id: 't_x', kind: 'sibling', label: 'Siblings' })
    saveDaycare(db, id, { ...profile, capacity: { infant: 4, toddler: 8, preschool: 12 } }, 'u_it1', nowIso)
    expect(d.capacity.infant).toBe(4)
    expect(d.tiers).toHaveLength(2)
    expect(db.audit[0].action).toBe('daycare.updated')
  })

  it('refuses non-IT callers, a missing name and impossible capacities', () => {
    expect(() => saveDaycare(db, null, profile, 'u_admin_aakuluk', nowIso)).toThrow('IT administrator')
    expect(() => saveDaycare(db, null, { ...profile, name: ' ' }, 'u_it1', nowIso)).toThrow('needs a name')
    expect(() => saveDaycare(db, null, { ...profile, capacity: { infant: -1, toddler: 0, preschool: 0 } }, 'u_it1', nowIso)).toThrow('capacity')
    expect(() => saveDaycare(db, null, { ...profile, capacity: { infant: 1.5, toddler: 0, preschool: 0 } }, 'u_it1', nowIso)).toThrow('capacity')
    expect(() => saveDaycare(db, 'dc_nope', profile, 'u_it1', nowIso)).toThrow('no such daycare')
  })
})

describe('policy template library editing by IT (§4.3, §4.9, persona review #6)', () => {
  const draft = { name: ' Elders First ', description: ' Grandchildren of elders ', tiers: [{ kind: 'general' as const, label: ' Elders’ grandchildren ', description: ' ' }] }

  it('adds, edits and removes a template, audited, without touching daycares that copied it', () => {
    const before = db.templates.length
    const id = saveTemplate(db, null, draft, 'u_it1', nowIso)
    expect(db.templates).toHaveLength(before + 1)
    expect(db.templates.find((x) => x.id === id)).toEqual({ id, name: 'Elders First', description: 'Grandchildren of elders', tiers: [{ kind: 'general', label: 'Elders’ grandchildren' }] })
    const sibling = db.templates.find((x) => x.name === 'Siblings First')!
    const aakuluk = db.daycares.find((d) => d.id === 'dc_aakuluk')!
    const rules = JSON.stringify(aakuluk.tiers)
    saveTemplate(db, sibling.id, { ...sibling, name: 'siblings first', tiers: [...sibling.tiers, { kind: 'general', label: 'Everyone else' }] }, 'u_it1', nowIso)
    expect(db.templates.find((x) => x.id === sibling.id)!.tiers).toHaveLength(2)
    removeTemplate(db, id, 'u_it1', nowIso)
    expect(db.templates.some((x) => x.id === id)).toBe(false)
    expect(JSON.stringify(aakuluk.tiers)).toBe(rules)
    expect(db.audit.slice(0, 3).map((a) => a.action)).toEqual(['template.removed', 'template.updated', 'template.created'])
  })

  it('refuses non-IT callers, missing names, duplicates and impossible tiers', () => {
    expect(() => saveTemplate(db, null, draft, 'u_admin_aakuluk', nowIso)).toThrow('IT administrator')
    expect(() => removeTemplate(db, db.templates[0].id, 'u_admin_aakuluk', nowIso)).toThrow('IT administrator')
    expect(() => saveTemplate(db, null, { ...draft, name: '  ' }, 'u_it1', nowIso)).toThrow('needs a name')
    expect(() => saveTemplate(db, null, { ...draft, name: 'general fifo' }, 'u_it1', nowIso)).toThrow('already exists')
    expect(() => saveTemplate(db, null, { ...draft, tiers: [] }, 'u_it1', nowIso)).toThrow('1 to 6 tiers')
    expect(() => saveTemplate(db, null, { ...draft, tiers: Array(7).fill(draft.tiers[0]) }, 'u_it1', nowIso)).toThrow('1 to 6 tiers')
    expect(() => saveTemplate(db, null, { ...draft, tiers: [{ kind: 'vip' as never, label: 'VIP' }] }, 'u_it1', nowIso)).toThrow('unknown tier kind')
    expect(() => saveTemplate(db, null, { ...draft, tiers: [{ kind: 'sibling', label: ' ' }] }, 'u_it1', nowIso)).toThrow('needs a label')
    // Same precedence as SQL: an unknown kind anywhere wins over an empty label earlier on.
    expect(() => saveTemplate(db, null, { ...draft, tiers: [{ kind: 'general', label: '' }, { kind: 'bogus' as never, label: 'x' }] }, 'u_it1', nowIso)).toThrow('unknown tier kind')
    expect(() => saveTemplate(db, 'tpl_nope', draft, 'u_it1', nowIso)).toThrow('no such template')
    expect(() => removeTemplate(db, 'tpl_nope', 'u_it1', nowIso)).toThrow('no such template')
  })
})

describe('audit log search and export (persona review #14)', () => {
  beforeEach(() => {
    db.audit = [
      // Newest first, as the log is kept. 04:30 UTC on the 25th is still the 24th in Iqaluit.
      { id: 'a4', actor: 'system', action: 'offer.expired', detail: 'Offer o1 expired unanswered', at: '2026-12-25T15:00:00.000Z' },
      { id: 'a3', actor: 'u_it1', action: 'role.granted', detail: 'Role staff granted', at: '2026-12-25T05:30:00.000Z' },
      { id: 'a2', actor: 'u_admin_aakuluk', action: 'offer.created', detail: 'Offer created', at: '2026-12-25T04:30:00.000Z' },
      { id: 'a1', actor: 'u_gone', action: 'auth.login', detail: 'Signed in', at: '2026-12-20T12:00:00.000Z' },
    ]
  })

  it('filters by actor, action and Iqaluit day, pages, and names actors', () => {
    const all = searchAudit(db, {}, 0, 50, 'u_it1')
    expect(all.total).toBe(4)
    expect(all.actions).toEqual(['auth.login', 'offer.created', 'offer.expired', 'role.granted'])
    expect(all.rows.map((r) => r.actorName)).toEqual(['system', 'Will Thomas', 'Rhoda Nauyuq', 'u_gone'])
    expect(searchAudit(db, { actor: 'system' }, 0, 50, 'u_it1').rows.map((r) => r.id)).toEqual(['a4'])
    expect(searchAudit(db, { action: 'offer.created' }, 0, 50, 'u_it1').rows.map((r) => r.id)).toEqual(['a2'])
    expect(searchAudit(db, { from: '2026-12-25' }, 0, 50, 'u_it1').rows.map((r) => r.id)).toEqual(['a4', 'a3'])
    expect(searchAudit(db, { from: '2026-12-21', to: '2026-12-24' }, 0, 50, 'u_it1').rows.map((r) => r.id)).toEqual(['a2'])
    const page2 = searchAudit(db, {}, 2, 2, 'u_it1')
    expect(page2.rows.map((r) => r.id)).toEqual(['a2', 'a1'])
    expect(page2.total).toBe(4)
  })

  it('lists newest first by time, even if entries were stored out of order', () => {
    db.audit.push({ id: 'a5', actor: 'u_it1', action: 'auth.login', detail: 'Seeded late', at: '2026-12-24T12:00:00.000Z' })
    expect(searchAudit(db, {}, 0, 50, 'u_it1').rows.map((r) => r.id)).toEqual(['a4', 'a3', 'a2', 'a5', 'a1'])
  })

  it('exports every match and records the export', () => {
    const rows = exportAudit(db, { action: 'offer.expired', from: '2026-12-01' }, 'u_it1', nowIso)
    expect(rows.map((r) => r.id)).toEqual(['a4'])
    expect(db.audit[0]).toMatchObject({ actor: 'u_it1', action: 'audit.exported', detail: 'Audit log exported: 1 entries; filters: action=offer.expired, from=2026-12-01' })
    exportAudit(db, {}, 'u_it1', nowIso)
    expect(db.audit[0].detail).toBe('Audit log exported: 5 entries')
  })

  it('is for IT administrators only and refuses bad pages and dates', () => {
    expect(() => searchAudit(db, {}, 0, 50, 'u_admin_aakuluk')).toThrow('IT administrator')
    expect(() => exportAudit(db, {}, 'u_admin_aakuluk', nowIso)).toThrow('IT administrator')
    expect(() => searchAudit(db, {}, -1, 50, 'u_it1')).toThrow('page out of range')
    expect(() => searchAudit(db, {}, 0, 201, 'u_it1')).toThrow('page out of range')
    expect(() => searchAudit(db, { from: '25/12/2026' }, 0, 50, 'u_it1')).toThrow('YYYY-MM-DD')
    expect(() => searchAudit(db, { to: '2026-02-30' }, 0, 50, 'u_it1')).toThrow('YYYY-MM-DD')
  })
})

describe('offer deadline wording (copy pass, UX-13)', () => {
  it('reads like a person wrote it, on Iqaluit time, the same in every month', () => {
    // 00:08 UTC on the 31st is still the 30th in Iqaluit (UTC−5).
    expect(offerDeadlineText('2026-12-31T00:08:00Z')).toBe('Wed 30 Dec at 7:08 p.m.')
    expect(offerDeadlineText('2026-09-15T16:00:00Z')).toBe('Tue 15 Sep at 12:00 p.m.')
    expect(offerDeadlineText('2026-07-01T04:05:00Z')).toBe('Wed 1 Jul at 12:05 a.m.')
  })

  it('goes into the offer notification', () => {
    const offer = makeOffer(db, 'we_joanasie_tb', 'u_admin_tundra', nowIso)
    const n = db.notifications.find((x) => x.event === 'offer' && x.body.includes('respond by'))!
    // The deadline's "p.m." ends the sentence: no second full stop.
    expect(n.body).toBe(`You have a daycare offer waiting. Sign in to respond by ${offerDeadlineText(offer.expiresAt)}`)
    expect(n.body).toMatch(/[ap]\.m\.$/)
    expect(n.body).not.toMatch(/\d{4}-\d{2}-\d{2}/)
  })
})

describe('offer deadline reminders (§4.2.3, 00032)', () => {
  const HOUR = 3600000
  const at = (ms: number) => new Date(ms).toISOString()
  const reminders = (userId: string) => db.notifications.filter((n) => n.userId === userId && n.event === 'offer_reminder')
  // Seed: Leah's offer for Maata at Sikusiilaq went out 2 days ago and closes in 5.
  const maataOffer = () => db.offers.find((o) => o.id === 'off_maata_sk')!

  it('reminds once, with the deadline and no names, when less than a day is left', () => {
    expect(remindExpiringOffers(db, at(NOW + 4 * DAY - HOUR))).toBe(0)
    expect(reminders('u_leah')).toHaveLength(0)
    const when = at(NOW + 4 * DAY + HOUR)
    expect(remindExpiringOffers(db, when)).toBe(1)
    expect(maataOffer().remindedAt).toBe(when)
    const [n] = reminders('u_leah')
    expect(n.body).toBe(
      `Reminder: you have less than a day to answer your daycare offer. Sign in to respond by ${offerDeadlineText(maataOffer().expiresAt)}`
    )
    expect(n.body).not.toMatch(/Maata|Sikusiilaq/)
    expect(n.channels.map((c) => c.channel)).toEqual(['sms', 'push', 'email'])
    expect(remindExpiringOffers(db, at(NOW + 4.5 * DAY))).toBe(0)
    expect(reminders('u_leah')).toHaveLength(1)
  })

  it('reminds at exactly a day left for a 2-day window, and never for a 1-day window', () => {
    db.settings.offerWindowDays = 2
    const two = makeOffer(db, 'we_joanasie_tb', 'u_admin_tundra', nowIso)
    expect(remindExpiringOffers(db, at(NOW + DAY - 1))).toBe(0)
    expect(remindExpiringOffers(db, at(NOW + DAY))).toBe(1)
    expect(two.remindedAt).toBe(at(NOW + DAY))

    db.settings.offerWindowDays = 1
    const one = makeOffer(db, 'we_elisapee_aa', 'u_admin_aakuluk', nowIso)
    for (const t of [NOW, NOW + 12 * HOUR, NOW + DAY - 1]) expect(remindExpiringOffers(db, at(t))).toBe(0)
    expect(one.remindedAt).toBeUndefined()
  })

  it('never reminds about an answered or overdue offer', () => {
    declineOffer(db, 'off_maata_sk', 'u_leah', nowIso)
    expect(remindExpiringOffers(db, at(NOW + 4.5 * DAY))).toBe(0)
    db = buildSeed(NOW)
    // Past the deadline but not yet swept: no reminder either.
    expect(remindExpiringOffers(db, at(NOW + 5 * DAY + 1))).toBe(0)
    expect(reminders('u_leah')).toHaveLength(0)
  })

  it('repeats the last-chance warning on a second offer from the same daycare', () => {
    // Seed: Elisapee missed Aakuluk's last offer.
    const second = makeOffer(db, 'we_elisapee_aa', 'u_admin_aakuluk', nowIso)
    expect(remindExpiringOffers(db, at(new Date(second.expiresAt).getTime() - 12 * HOUR))).toBe(1)
    expect(reminders('u_dora')[0].body).toMatch(/^Reminder: .* An earlier offer from this daycare went unanswered: if this one does too, your child comes off its waitlist\.$/)
  })
})

describe('age group now, on Iqaluit’s date (00025)', () => {
  it('reads a moment as its Iqaluit date, so an evening isn’t tomorrow yet', () => {
    // 03:00 UTC on the 26th is 22:00 on the 25th in Iqaluit: 17 months, not 18.
    expect(ageGroupFor('2025-06-26', '2026-12-26T03:00:00.000Z')).toBe('infant')
    expect(ageGroupFor('2025-06-26', '2026-12-26T06:00:00.000Z')).toBe('toddler')
    expect(ageGroupFor('2025-06-26', '2026-12-26')).toBe('toddler')
  })
})

describe('privacy fixes from an independent review (00030)', () => {
  it('hides the waiting total when it would undo an age group’s "<5"', () => {
    const g = (infant: number, toddler: number, preschool: number) => ({ infant, toddler, preschool })
    expect(childrenWaitingShown(g(6, 5, 2), 13)).toBeNull() // one suppressed group: 13 − 11 = 2
    expect(childrenWaitingShown(g(6, 1, 1), 8)).toBeNull() // two summing to 2: both 1
    expect(childrenWaitingShown(g(6, 4, 4), 14)).toBeNull() // two summing to 8: both 4
    expect(childrenWaitingShown(g(6, 2, 3), 11)).toBe('11') // two summing to 5: each 1–4
    expect(childrenWaitingShown(g(2, 2, 3), 7)).toBe('7') // three summing to 7 (the demo)
    expect(childrenWaitingShown(g(1, 1, 1), 3)).toBe('<5')
    expect(childrenWaitingShown(g(6, 5, 0), 11)).toBe('11')
    expect(childrenWaitingShown(g(0, 0, 0), 0)).toBe('0')
  })

  it('an IT administrator can’t grant themselves a role', () => {
    expect(() => grantRole(db, 'u_it1', 'staff', 'dc_aakuluk', 'u_it1', nowIso)).toThrow('grant yourself')
    grantRole(db, 'u_it1', 'staff', 'dc_aakuluk', 'u_it2', nowIso)
    expect(db.users.find((u) => u.id === 'u_it1')!.grants.some((x) => x.role === 'staff')).toBe(true)
  })
})

describe('priority rules saved on the list they were built from (00053)', () => {
  const daycare = () => db.daycares.find((d) => d.id === 'dc_aakuluk')!
  it('refuses a list built before another save, and changes nothing', () => {
    const loaded = daycare().tiers.map((x) => x.id)
    const ids = replaceTiers(db, 'dc_aakuluk', [{ kind: 'general', label: 'Everyone' }], loaded)
    expect(ids).toEqual(daycare().tiers.map((x) => x.id))
    expect(ids.some((id) => loaded.includes(id))).toBe(false)
    const before = JSON.stringify(daycare().tiers)
    expect(() => replaceTiers(db, 'dc_aakuluk', [{ kind: 'sibling', label: 'Siblings' }], loaded)).toThrow(TIERS_CHANGED)
    expect(() => replaceTiers(db, 'dc_aakuluk', [{ kind: 'sibling', label: 'Siblings' }], [])).toThrow(TIERS_CHANGED)
    expect(JSON.stringify(daycare().tiers)).toBe(before)
    // On the current list (an Undo naming what its change saved): saved.
    replaceTiers(db, 'dc_aakuluk', [{ kind: 'sibling', label: 'Siblings' }, { kind: 'general', label: 'Everyone' }], ids)
    expect(daycare().tiers.map((x) => x.label)).toEqual(['Siblings', 'Everyone'])
  })

  it('still needs at least one tier', () => {
    expect(() => replaceTiers(db, 'dc_aakuluk', [], daycare().tiers.map((x) => x.id))).toThrow('at least one tier')
  })
})

describe('IT dialogs saved on what they opened with (00055)', () => {
  const asOpened = (id: string) => {
    const d = db.daycares.find((x) => x.id === id)!
    return { name: d.name, description: d.description, address: d.address, phone: d.phone, email: d.email, hours: d.hours, fees: d.fees, languages: [...d.languages], photoEmoji: d.photoEmoji, capacity: { ...d.capacity } }
  }
  it('refuses a daycare edit built before another, and saves one built on the current profile', () => {
    const opened = asOpened('dc_aakuluk')
    saveDaycare(db, 'dc_aakuluk', { ...opened, capacity: { ...opened.capacity, toddler: opened.capacity.toddler + 2 } }, 'u_it1', nowIso, opened)
    expect(() => saveDaycare(db, 'dc_aakuluk', { ...opened, phone: '867-000-0000' }, 'u_it1', nowIso, opened)).toThrow(DAYCARE_CHANGED)
    expect(() => saveDaycare(db, 'dc_aakuluk', { ...opened, phone: '867-000-0000' }, 'u_it1', nowIso, null)).toThrow(DAYCARE_CHANGED)
    expect(db.daycares.find((x) => x.id === 'dc_aakuluk')!.capacity.toddler).toBe(opened.capacity.toddler + 2)
    const now = asOpened('dc_aakuluk')
    saveDaycare(db, 'dc_aakuluk', { ...now, phone: '867-000-0000' }, 'u_it1', nowIso, now)
    expect(asOpened('dc_aakuluk')).toMatchObject({ phone: '867-000-0000', capacity: { toddler: opened.capacity.toddler + 2 } })
    // Adding one names nothing.
    expect(saveDaycare(db, null, { ...now, name: 'New One' }, 'u_it1', nowIso, null)).toMatch(/^dc_/)
  })
  it('refuses a template edit built before another', () => {
    const tpl = db.templates[0]
    const opened = { name: tpl.name, description: tpl.description, tiers: tpl.tiers.map((x) => ({ ...x })) }
    saveTemplate(db, tpl.id, { ...opened, description: 'Changed' }, 'u_it1', nowIso, opened)
    expect(() => saveTemplate(db, tpl.id, { ...opened, name: `${opened.name} 2` }, 'u_it1', nowIso, opened)).toThrow(TEMPLATE_CHANGED)
    const now = db.templates.find((x) => x.id === tpl.id)!
    saveTemplate(db, tpl.id, { name: now.name, description: now.description, tiers: now.tiers }, 'u_it1', nowIso, { name: now.name, description: now.description, tiers: now.tiers })
  })
})
