import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { backend, useQuery } from '../../backend'
import { newRequestKey } from '../../backend/requestKey'
import { fingerprint, readCopy, removeCopy, writeCopy } from '../../backend/offlineCopy'
import { useSession } from '../../auth'
import type { FamilyChild } from '../../backend/types'
import { PER_DAYCARE_CRITERIA } from '../../domain/types'
import type { AgeGroup, FormField, PerDaycareCriterion } from '../../domain/types'
import { ageGroupNeeded } from '../../domain/waitlist'
import { Badge, Button, buttonClass, Card, Checkbox, ErrorState, Field, inputClass, Loading, Note, queryFallback, SectionTitle, useToast } from '../../components/ui'
import { formatDay } from '../../i18n/dates'
import { AvailabilityStrip, groupName, groupNameWithAges } from '../../components/Availability'
import { usePageTitle } from '../../components/usePageTitle'
import { NO_ANSWERS, PriorityByDaycare, type PerDaycareAnswers } from '../../components/PriorityByDaycare'

const SYSTEM_IDS = ['name', 'dob', 'desiredStartDate', 'indigenous', 'sibling', 'staffChild', 'neighbourhood']
// The test for "the same child" (00041, 00050): name, case and spaces aside, and birthday.
const sameChildAs = (a: { name: string; dob: string }, b: { name: string; dob: string }) =>
  a.name.trim().toLowerCase() === b.name.trim().toLowerCase() && a.dob === b.dob

// Asked once per ranked daycare, in step 3 (W-1): a sibling enrolled, a
// parent working, or living in the neighbourhood is about one daycare.
const perDaycare = (id: string): id is PerDaycareCriterion => (PER_DAYCARE_CRITERIA as string[]).includes(id)

/** Today's date ("2026-12-25") on Iqaluit's clock, for date-input limits. */
function iqaluitToday(): string {
  return new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'America/Iqaluit' }).format(new Date())
}

// Unified application (SPEC §4.2.1). The form renders dynamically from the
// IT-Administrator-managed schema; system fields map onto the child record,
// custom fields land in formData.
//
// UX-7: a daycare's Apply button arrives here as /apply?daycare=<id>
// (through sign-in if needed) with that daycare already first. Every
// problem shows at its field at once, and focus goes to the first. Once the
// dates are in, ranking cards outline the age group this child needs.
//
// Persona review #4: a child whose application closed can be picked
// instead of typed again (/apply?child=<id> from their card). Name and
// date of birth come from their record; the rest is filled in from it and
// can change. It goes through reapply(): a new application, every place
// from today.
export function ApplyPage() {
  const { t, i18n } = useTranslation()
  const lang = i18n.language
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const schemaQ = useQuery(() => backend.getFormSchema())
  usePageTitle(t('apply.title', 'Apply to daycares'))
  const daycaresQ = useQuery(() => backend.listDaycares())
  const familyQ = useQuery(() => backend.getFamily())
  const [values, setValues] = useState<Record<string, string | boolean>>({})
  // The daycares each per-daycare question is ticked for.
  const [answers, setAnswers] = useState<PerDaycareAnswers>(NO_ANSWERS)
  const fromDaycare = params.get('daycare')
  const childParam = params.get('child')
  // Which existing child this is for; null = a new child.
  const [forChild, setForChild] = useState<string | null>(childParam)
  // After the server said this child is already applying: pick their
  // "already applying" choice once My family shows it (review, 2027-01-01).
  const [pickApplying, setPickApplying] = useState<{ name: string; dob: string } | null>(null)
  const prefilled = useRef(false)
  const [ranked, setRanked] = useState<string[]>(() => (fromDaycare ? [fromDaycare] : []))
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [rankError, setRankError] = useState<string | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  // Bumped on each failed submit, so focus moves after the errors render.
  const [attempt, setAttempt] = useState(0)
  // A double tap must not send two applications.
  const inFlight = useRef(false)
  // One request key per submission (00041), the same for every retry, so a
  // submission sent twice makes one application even if the ranking or
  // answers changed in between. Another child (a different name, date of
  // birth or record) gets a new key. `again` is the child record applied for
  // again, kept for the retry: once the first try has landed, a refresh
  // shows that child with an open application, and the form must not turn
  // into a new child's (a new key, a second record). `tries` counts sends;
  // `before` is the applications on file before the first try, to recognise
  // the one it made.
  //
  // Kept on the phone until the application is confirmed (Will, 2026-12-26:
  // a copy on the phone is fine), so a reload, an app restart or leaving and
  // coming back still resends with the same key. The child is kept as a
  // fingerprint of the identity, not the name and birthday; `againId` is the
  // child record applied for again, looked up when My family has loaded.
  // Removed on sign-out with every other copy (offlineCopy.ts).
  const { session } = useSession()
  const keptAs = session ? `pending-request:${session.userId}` : null
  type Kept = { child: string; key: string; againId: string | null; tries: number; before: (string | null)[] }
  const request = useRef<{ child: string; key: string; again: FamilyChild | null; againId: string | null; tries: number; before: Set<string | null> } | null>(
    null
  )
  const restored = useRef(false)
  if (!restored.current && keptAs) {
    restored.current = true
    const kept = readCopy<Kept>(keptAs)?.data
    if (kept?.key) request.current = { child: kept.child, key: kept.key, again: null, againId: kept.againId, tries: kept.tries, before: new Set(kept.before) }
  }
  const form = useRef<HTMLDivElement>(null)
  const toast = useToast()

  useEffect(() => {
    if (attempt === 0) return
    form.current?.querySelector<HTMLElement>('[aria-invalid="true"], [data-error-focus]')?.focus()
  }, [attempt])

  // Children who can apply again: their last application closed, no spot,
  // and no other record for the same child applying or with a spot (00052).
  const family = familyQ.data ?? []
  const twinBusy = (c: FamilyChild) =>
    family.some((x) => x.childId !== c.childId && sameChildAs(x, c) && (x.applicationStatus === 'pending' || !!x.enrolledDaycareName))
  const closed = family.filter((c) => c.applicationStatus === 'withdrawn' && !c.enrolledDaycareName && !twinBusy(c))
  // A child whose application to apply again is still unresolved stays a choice.
  const pending =
    request.current?.again ?? (request.current?.againId ? ((familyQ.data ?? []).find((c) => c.childId === request.current?.againId) ?? null) : null)
  const eligible = pending && !closed.some((c) => c.childId === pending.childId) ? [...closed, pending] : closed
  const existing = eligible.find((c) => c.childId === forChild) ?? null
  // Children already applying (W-3): a new application would be a second
  // record on the same lists, so picking one leads to their ranking on My
  // family, with this daycare added. A child whose resend is unresolved is
  // the one case above, not here.
  const applying = (familyQ.data ?? []).filter(
    (c) => c.applicationStatus === 'pending' && c.applicationId && !eligible.some((e) => e.childId === c.childId)
  )
  const openChild = applying.find((c) => c.childId === forChild) ?? null
  const fillFrom = (c: FamilyChild | null) => {
    setErrors({})
    setValues(
      c
        ? {
            desiredStartDate: c.desiredStartDate,
            indigenous: !!c.criteria.indigenous,
            ...c.formData,
          }
        : {}
    )
    setAnswers(
      c
        ? { sibling: c.criteria.sibling ?? [], staffChild: c.criteria.staffChild ?? [], neighbourhood: c.criteria.neighbourhood ?? [] }
        : NO_ANSWERS
    )
  }
  useEffect(() => {
    if (!pickApplying || !familyQ.data) return
    const c = familyQ.data.find((x) => x.applicationStatus === 'pending' && x.applicationId && sameChildAs(x, pickApplying))
    if (!c) return
    setPickApplying(null)
    setForChild(c.childId)
  }, [pickApplying, familyQ.data])
  // My family can hang on a flaky connection (12 requests); after 3 s the
  // form goes on, and the choices arrive where a line holds their place.
  const [stopWaiting, setStopWaiting] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setStopWaiting(true), 3000)
    return () => clearTimeout(timer)
  }, [])

  // Arriving from a child's "Apply again": fill the form once it's loaded.
  useEffect(() => {
    if (prefilled.current || !familyQ.data || !childParam) return
    prefilled.current = true
    const c = familyQ.data.find((x) => x.childId === childParam && x.applicationStatus === 'withdrawn' && !x.enrolledDaycareName) ?? null
    // Another record for the same child applying (00052): that's the one
    // to add daycares to.
    const twin = c && familyQ.data.find((x) => x.childId !== c.childId && sameChildAs(x, c) && x.applicationStatus === 'pending' && x.applicationId)
    if (twin) {
      setForChild(twin.childId)
      return
    }
    setForChild(c && !twinBusy(c) ? c.childId : null)
    fillFrom(c && !twinBusy(c) ? c : null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [familyQ.data, childParam])

  const schema = schemaQ.data
  if (schemaQ.error && !schema) return <ErrorState onRetry={schemaQ.reload} />
  if (!schema || !daycaresQ.data) return <Loading />
  // Coming to apply again for a child: wait for their record. With a kept
  // request from an earlier visit, wait for My family too: the submit checks
  // it to start a new key if that request's application was withdrawn since,
  // rather than resending a key the server answers with the closed one.
  if (childParam || request.current) {
    const wait = queryFallback(familyQ)
    if (wait) return wait
  }
  // Otherwise wait for My family too, unless it can't load: on a slow
  // connection the form used to come first and "Who is this application
  // for?" (children already applying, W-3) pop in 2 s later, above a name a
  // parent may already be typing (2027-01-01). If it fails, the form goes on
  // without the choices; the server still refuses a second record.
  if (!familyQ.data && !familyQ.error && !stopWaiting) return <Loading />
  const daycares = daycaresQ.data
  // A ?daycare= that isn't one of ours is just ignored.
  const rankedIds = ranked.filter((id) => daycares.some((d) => d.id === id))
  // A daycare that marked this child ineligible can't be added back.
  const notForChild = new Set(existing?.ineligibleDaycareIds ?? [])
  const available = daycares.filter((d) => !rankedIds.includes(d.id) && !notForChild.has(d.id))
  const today = iqaluitToday()
  const perDaycareFields = schema.fields.filter((f) => perDaycare(f.id))

  const childName = existing ? existing.name : String(values.name ?? '').trim()
  const dob = existing ? existing.dob : String(values.dob ?? '')
  const start = String(values.desiredStartDate ?? '')
  // The group this child will need, once both dates make sense (§4.2.7).
  const needed: AgeGroup | null =
    dob && start && dob <= today && start >= dob ? ageGroupNeeded({ dob, desiredStartDate: start }, new Date().toISOString()) : null
  const who = childName || t('apply.yourChild', 'your child')

  const setValue = (id: string, v: string | boolean) => {
    setValues((x) => ({ ...x, [id]: v }))
    if (errors[id]) setErrors(({ [id]: _, ...rest }) => rest)
  }
  const add = (id: string) => {
    setRanked((r) => [...r.filter((x) => rankedIds.includes(x)), id])
    setRankError(null)
  }
  const move = (id: string, dir: -1 | 1) =>
    setRanked(() => {
      const r = [...rankedIds]
      const i = r.indexOf(id)
      const j = i + dir
      if (i === -1 || j < 0 || j >= r.length) return r
      ;[r[i], r[j]] = [r[j], r[i]]
      return r
    })

  const validate = (): Record<string, string> => {
    const out: Record<string, string> = {}
    for (const f of schema.fields) {
      // An existing child's name and birthday come from their record.
      if (existing && (f.id === 'name' || f.id === 'dob')) continue
      // Ticking none is an answer too.
      if (perDaycare(f.id)) continue
      if (f.required && !values[f.id]) {
        // Say what's missing, not just that something is (W-7).
        out[f.id] =
          f.id === 'name'
            ? t('apply.needName', 'Enter your child’s full name.')
            : f.id === 'dob'
              ? t('apply.needDob', 'Enter your child’s date of birth.')
              : f.id === 'desiredStartDate'
                ? t('apply.needStart', 'Enter the date you’d like your child to start.')
                : f.type === 'checkbox'
                  ? t('apply.mustTick', 'Tick this box to apply.')
                  : f.type === 'select'
                    ? t('apply.mustChoose', 'Choose one.')
                    : t('apply.needAnswer', 'Answer this question to apply.')
      }
    }
    // The same child typed again (W-3): name and birthday match one on file.
    // Not one the first try of this submission made, so a resend still goes.
    if (!existing && childName && dob) {
      const mine = request.current?.child === fingerprint(`new:${childName.toLowerCase()}|${dob}`) ? request.current.before : null
      const same = (familyQ.data ?? []).find(
        (c) => c.name.trim().toLowerCase() === childName.toLowerCase() && c.dob === dob && !(mine && c.applicationId && !mine.has(c.applicationId))
      )
      if (same)
        out.name = same.enrolledDaycareName && same.applicationStatus !== 'pending'
          ? t('apply.sameChildEnrolled', '{{child}}, born {{date}}, already has a spot at {{daycare}}.', { child: same.name, date: formatDay(same.dob, lang), daycare: same.enrolledDaycareName })
          : t('apply.sameChild', '{{child}}, born {{date}}, is already on file. Choose them under “Who is this application for?” above.', { child: same.name, date: formatDay(same.dob, lang) })
    }
    if (dob && dob > today) out.dob = t('apply.dobFuture', 'The date of birth can’t be in the future.')
    if (dob && start && start < dob) out.desiredStartDate = t('apply.startBeforeDob', 'The start date can’t be before the date of birth.')
    return out
  }

  const submit = async () => {
    if (inFlight.current) return
    const found = validate()
    const noDaycares = rankedIds.length === 0
    setErrors(found)
    setRankError(noDaycares ? t('apply.noDaycares', 'Add at least one daycare to your ranked list.') : null)
    setFailed(null)
    if (Object.keys(found).length > 0 || noDaycares) {
      setAttempt((n) => n + 1)
      return
    }
    inFlight.current = true
    setSubmitting(true)
    const child = fingerprint(existing ? `record:${existing.childId}` : `new:${childName.toLowerCase()}|${dob}`)
    const same = (c: { name: string; dob: string }) => c.name.trim().toLowerCase() === childName.trim().toLowerCase() && c.dob === dob
    const isThisChild = (c: FamilyChild) => (existing ? c.childId === existing.childId : same(c))
    // The first try landed and its application was withdrawn since (another
    // tab or device): the key would answer with that closed application, so
    // this is a new submission.
    const landedThenClosed =
      request.current?.child === child &&
      (familyQ.data ?? []).some(
        (c) => isThisChild(c) && c.applicationId && !request.current!.before.has(c.applicationId) && c.applicationStatus === 'withdrawn'
      )
    if (request.current?.child !== child || landedThenClosed)
      request.current = {
        child,
        key: newRequestKey(),
        again: existing,
        againId: existing?.childId ?? null,
        tries: 0,
        // Applications on file before the first try, to recognise the one it
        // made if an answer is lost (on any try).
        before: new Set((familyQ.data ?? []).map((c) => c.applicationId)),
      }
    request.current.tries += 1
    if (keptAs)
      writeCopy<Kept>(keptAs, {
        child: request.current.child,
        key: request.current.key,
        againId: request.current.againId,
        tries: request.current.tries,
        before: [...request.current.before],
      })
    const requestKey = request.current.key
    const retried = request.current.tries > 1
    const before = request.current.before
    const sent = (applicationId: string) => {
      // Confirmed: the next submission is a new one.
      if (keptAs) removeCopy(keptAs)
      request.current = null
      toast.success(
        retried
          ? // The server answers a resend with the first application, as it was
            // sent: changes made between the tries may not be in it.
            t('apply.submittedRetry', 'Application sent. If you changed anything after the first try, check {{child}}’s waitlists on My family.', { child: childName })
          : t('apply.submitted', 'Application sent. {{child}} is on the waitlists you ranked, free of charge.', { child: childName })
      )
      // My family brings the new child into view (and highlights it).
      navigate('/family', { state: { newApplicationId: applicationId } })
    }
    try {
      // Answers only for the daycares still ranked.
      const onList = (ids: string[]) => ids.filter((id) => rankedIds.includes(id))
      const criteria = {
        indigenous: !!values.indigenous,
        sibling: onList(answers.sibling),
        staffChild: onList(answers.staffChild),
        neighbourhood: onList(answers.neighbourhood),
      }
      const formData = Object.fromEntries(Object.entries(values).filter(([k]) => !SYSTEM_IDS.includes(k)))
      const applicationId = existing
        ? await backend.reapply(existing.childId, { desiredStartDate: start, criteria, formData, rankedDaycareIds: rankedIds, requestKey })
        : await backend.submitApplication({ name: childName, dob, desiredStartDate: start, criteria, formData, rankedDaycareIds: rankedIds, requestKey })
      sent(applicationId)
    } catch (e) {
      const message = (e as Error).message
      // No answer in time (src/backend/fetchTimeout.ts): the server may
      // still have saved it. Look for an application that wasn't on file
      // before, for this child. Sending it again is safe either way: the
      // request key makes the server answer with the first application.
      if (/AbortError|No answer after/.test(message ?? '')) {
        const family = await backend.getFamily().catch(() => null)
        const made = family?.find((c) => c.applicationId && !before.has(c.applicationId) && isThisChild(c))
        if (made?.applicationId) {
          sent(made.applicationId)
          return
        }
        inFlight.current = false
        setSubmitting(false)
        setFailed(
          family
            ? t('apply.noAnswerNotFound', 'The server didn’t answer in time, and this application isn’t on My family, so it doesn’t look like it went through. Try again.')
            : t('apply.noAnswerResend', 'The server didn’t answer in time, so it isn’t clear whether this went through. You can send it again: if the first one arrived, you won’t apply twice.')
        )
        return
      }
      inFlight.current = false
      setSubmitting(false)
      // The server found the child already applying or with a spot (00050,
      // 00052) while this page's copy of My family didn't show it yet (another
      // device, say). Refused, not lost: nothing to resend. Refresh, so the
      // child shows as "already applying" above (review of 2027-01-01).
      if (/already has an open application|already enrolled/.test(message ?? '')) {
        if (keptAs) removeCopy(keptAs)
        request.current = null
        setPickApplying({ name: existing ? existing.name : childName, dob })
        familyQ.reload()
        setFailed(
          /already enrolled/.test(message)
            ? t('apply.serverSameEnrolled', '{{child}} already has a spot at a daycare, so there’s no new application to make.', { child: childName })
            : t('apply.serverSameOpen', '{{child}} already has an application. Choose them under “Who is this application for?” above to add daycares to it.', { child: childName })
        )
        return
      }
      setFailed(message || t('ui.actionFailed', 'That didn’t go through. Check your connection and try again.'))
    }
  }

  const fieldControl = (f: FormField) => {
    const common = {
      className: inputClass,
      value: String(values[f.id] ?? ''),
      onChange: (e: { target: { value: string } }) => setValue(f.id, e.target.value),
    }
    if (f.type === 'select')
      return (
        <select {...common}>
          <option value="">—</option>
          {(f.options ?? []).map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </select>
      )
    // Dates: no birthday after today, no start before the birthday.
    const limits = f.id === 'dob' ? { max: today } : f.id === 'desiredStartDate' && dob ? { min: dob } : {}
    return <input type={f.type} autoComplete={f.id === 'name' ? 'off' : undefined} {...limits} {...common} />
  }

  return (
    <div ref={form} className="mx-auto max-w-3xl">
      <SectionTitle level={1}>{t('apply.title', 'Apply to daycares')}</SectionTitle>
      <p className="mb-4 text-sm text-slate-600">
        {t(
          'apply.intro',
          'One application covers every daycare you rank below — free of charge. Each daycare sees only the information relevant to its own centre; none of them see your ranking or where else you applied.'
        )}
      </p>

      <Card>
        <h2 className="mb-3 font-semibold text-arctic-800">{t('apply.childSection', '1. About your child')}</h2>
        {!familyQ.data && !familyQ.error && (
          <p className="mb-4 flex min-h-11 items-center text-sm text-slate-600" role="status">
            {t('apply.checkingChildren', 'Checking for children already on file…')}
          </p>
        )}
        {eligible.length + applying.length > 0 && (
          <fieldset className="mb-4">
            <legend className="mb-1 text-sm font-medium text-slate-800">{t('apply.forWho', 'Who is this application for?')}</legend>
            {[...eligible, ...applying, null].map((c) => (
              <label key={c?.childId ?? 'new'} className="flex min-h-11 cursor-pointer items-center gap-3 text-sm text-slate-800">
                <input
                  type="radio"
                  name="apply-for"
                  className="size-5 shrink-0 accent-arctic-700"
                  checked={forChild === (c?.childId ?? null)}
                  onChange={() => {
                    setForChild(c?.childId ?? null)
                    fillFrom(c)
                  }}
                />
                {c ? (
                  <span>
                    {c.name} <span className="text-slate-600">· {t('apply.bornOn', 'born {{date}}', { date: formatDay(c.dob, lang) })}</span>
                    {applying.includes(c) && <span className="text-slate-600"> · {t('apply.alreadyApplyingShort', 'already applying')}</span>}
                  </span>
                ) : (
                  t('apply.anotherChild', 'Another child')
                )}
              </label>
            ))}
          </fieldset>
        )}
        {openChild && <AlreadyApplying child={openChild} daycare={fromDaycare ? (daycares.find((d) => d.id === fromDaycare) ?? null) : null} />}
        {!openChild && existing && (
          <p className="mb-3 text-sm text-slate-700">
            {t('apply.againNote', 'A new application for {{child}}: every waitlist counts from today. Check the start date and answers below; they’re from last time.', {
              child: existing.name,
            })}
          </p>
        )}
        {!openChild && (
          <>
            <div className="grid gap-x-3 gap-y-4 sm:grid-cols-2">
              {schema.fields.filter((f) => !(existing && (f.id === 'name' || f.id === 'dob')) && !perDaycare(f.id)).map((f: FormField) =>
                f.type === 'checkbox' ? (
                  <div key={f.id} className="sm:col-span-2">
                    <Checkbox
                      label={f.label}
                      checked={!!values[f.id]}
                      onChange={(e) => setValue(f.id, e.target.checked)}
                      aria-invalid={errors[f.id] ? true : undefined}
                      aria-describedby={errors[f.id] ? `apply-error-${f.id}` : undefined}
                    />
                    {errors[f.id] && (
                      <p id={`apply-error-${f.id}`} className="text-sm font-medium text-rose-700">
                        {errors[f.id]}
                      </p>
                    )}
                  </div>
                ) : (
                  <Field key={f.id} label={f.label} required={f.required} error={errors[f.id]}>
                    {fieldControl(f)}
                  </Field>
                )
              )}
            </div>
            <p className="mt-3 text-sm text-slate-600">
              {t(
                'apply.criteriaNote',
                'Priority information is self-declared and shared only with the daycares you apply to — never with funders. Each daycare applies its own verification offline.'
              )}
            </p>
          </>
        )}
      </Card>

      {!openChild && (
        <>
          <Card className="mt-4">
            <h2 className="mb-3 font-semibold text-arctic-800">{t('apply.rankSection', '2. Rank your daycares')}</h2>
            {needed && (
              <p className="mb-3 text-sm text-slate-700">
                {t('apply.needsGroup', 'On the start date you chose, {{child}} will need a spot in the {{group}} group. It’s outlined on each daycare below.', {
                  child: who,
                  group: groupNameWithAges(t, needed),
                })}
              </p>
            )}
            {fromDaycare && rankedIds[0] === fromDaycare && rankedIds.length === 1 && (
              <p className="mb-3 text-sm text-slate-700">
                {t('apply.fromDaycare', '{{daycare}} is your first choice. Add any others you’d like, in order of preference.', {
                  daycare: daycares.find((d) => d.id === fromDaycare)!.name,
                })}
              </p>
            )}
            {existing && notForChild.size > 0 && (
              <p className="mb-3 text-sm text-slate-700">
                {t('apply.notForChild', 'Not available for {{child}}: {{daycares}}, which marked their place inactive.', {
                  child: existing.name,
                  daycares: new Intl.ListFormat(lang, { type: 'conjunction' }).format(daycares.filter((d) => notForChild.has(d.id)).map((d) => d.name)),
                })}
              </p>
            )}
            {rankedIds.length === 0 && !rankError && (
              <p className="mb-2 text-sm text-slate-500">{t('apply.rankEmpty', 'Add daycares below — your first pick is choice #1.')}</p>
            )}
            {rankError && (
              <p data-error-focus tabIndex={-1} className="mb-2 text-sm font-medium text-rose-700 focus:outline-none">
                {rankError}
              </p>
            )}
            <ol className="space-y-2">
              {rankedIds.map((id, i) => {
                const d = daycares.find((x) => x.id === id)!
                return (
                  <li key={id} className="rounded-lg border border-slate-200 p-2">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <Badge tone="arctic">#{i + 1}</Badge>
                        <span className="text-sm font-medium">
                          <span aria-hidden="true">{d.photoEmoji} </span>
                          {d.name}
                        </span>
                      </div>
                      <div className="flex shrink-0 gap-1">
                        <Button
                          variant="secondary"
                          size="icon"
                          onClick={() => move(id, -1)}
                          disabled={i === 0}
                          aria-label={t('apply.moveUp', 'Move {{daycare}} up', { daycare: d.name })}
                        >
                          ↑
                        </Button>
                        <Button
                          variant="secondary"
                          size="icon"
                          onClick={() => move(id, 1)}
                          disabled={i === rankedIds.length - 1}
                          aria-label={t('apply.moveDown', 'Move {{daycare}} down', { daycare: d.name })}
                        >
                          ↓
                        </Button>
                        <Button
                          variant="danger"
                          size="icon"
                          onClick={() => setRanked(rankedIds.filter((x) => x !== id))}
                          aria-label={t('apply.remove', 'Remove {{daycare}}', { daycare: d.name })}
                        >
                          ✕
                        </Button>
                      </div>
                    </div>
                    <div className="mt-2">
                      <AvailabilityStrip availability={d.availability} highlight={needed ?? undefined} />
                    </div>
                    {needed && d.availability[needed] === 'not_offered' && (
                      <Note tone="warning" className="mt-2">
                        {t('apply.notOfferedWarn', '{{daycare}} doesn’t take children in the {{group}} group, so it can’t offer {{child}} a spot for that start date.', {
                          daycare: d.name,
                          group: groupName(t, needed),
                          child: who,
                        })}
                      </Note>
                    )}
                  </li>
                )
              })}
            </ol>
            {available.length > 0 && (
              <div className="mt-3 flex flex-wrap gap-2">
                {available.map((d) => (
                  <Button key={d.id} variant="secondary" onClick={() => add(d.id)}>
                    + <span aria-hidden="true">{d.photoEmoji}</span> {d.name}
                  </Button>
                ))}
              </div>
            )}
          </Card>

          {perDaycareFields.length > 0 && (
            <Card className="mt-4">
              <h2 className="mb-1 font-semibold text-arctic-800">{t('apply.priorityByDaycare', '3. Priority at each daycare')}</h2>
              <p className="mb-3 text-sm text-slate-700">
                {t(
                  'apply.priorityByDaycareNote',
                  'Some daycares give priority to a child with a brother or sister there, a parent who works there, or a family in their neighbourhood. Tick each daycare it’s true for. Each daycare sees only what you tick for it, never your answers for the others.'
                )}
              </p>
              {rankedIds.length === 0 ? (
                <p className="text-sm text-slate-600">{t('apply.priorityRankFirst', 'Add daycares to your ranking first; they’ll be listed here.')}</p>
              ) : (
                <PriorityByDaycare
                  fields={perDaycareFields}
                  daycares={rankedIds.map((id) => daycares.find((x) => x.id === id)!)}
                  answers={answers}
                  onChange={setAnswers}
                />
              )}
            </Card>
          )}

          {failed && (
            <Note tone="error" className="mt-3">
              <p role="alert">{failed}</p>
            </Note>
          )}
          <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-3">
            <Button onClick={submit} busy={submitting} className="w-full sm:w-auto">
              {t('apply.submit', 'Submit application — free')}
            </Button>
            {/* All three live under "Manage…" on My family (since 2026-12-25). */}
            <span className="text-sm text-slate-600">
              {t('apply.submitNoteManage', 'Afterwards you can change your ranking, leave individual waitlists, or withdraw, from My family.')}
            </span>
          </div>
        </>
      )}
    </div>
  )
}

// A child who already has an open application (W-3): more daycares go on
// that application, through its ranking on My family (dates kept, one
// record), not on a second one. Arriving from a daycare's Apply button,
// that daycare is added for them there.
function AlreadyApplying({ child, daycare }: { child: FamilyChild; daycare: { id: string; name: string } | null }) {
  const { t } = useTranslation()
  const on = daycare && child.positions.find((p) => p.daycareId === daycare.id)
  const left = daycare && child.leftDaycareIds.includes(daycare.id)
  const inactive = daycare && child.ineligibleDaycareIds.includes(daycare.id)
  return (
    <div className="space-y-3">
      <Note tone="info">
        {t(
          'apply.alreadyApplying',
          '{{child}} already has an application. Add more daycares to it instead of applying again: {{child}} keeps their place on every list, and you keep one application.',
          { child: child.name }
        )}
      </Note>
      {daycare && on && (
        <p className="text-base text-slate-700">{t('apply.alreadyOnList', '{{child}} is already on {{daycare}}’s waitlist.', { child: child.name, daycare: daycare.name })}</p>
      )}
      {daycare && !on && inactive && (
        <p className="text-base text-slate-700">
          {t('apply.cantAddInactive', '{{daycare}} marked {{child}}’s place inactive, so it can’t be added.', { child: child.name, daycare: daycare.name })}
        </p>
      )}
      {daycare && !on && !inactive && left && (
        <p className="text-base text-slate-700">
          {t('apply.cantAddLeft', '{{child}} left {{daycare}}’s waitlist on this application, so it can’t be added to it again.', { child: child.name, daycare: daycare.name })}
        </p>
      )}
      {daycare && !on && !inactive && !left ? (
        <Link className={buttonClass('primary') + ' w-full sm:w-auto'} to={`/family?rerank=${encodeURIComponent(child.childId)}&add=${encodeURIComponent(daycare.id)}`}>
          {t('apply.addToRanking', 'Add {{daycare}} to {{child}}’s ranking', { child: child.name, daycare: daycare.name })}
        </Link>
      ) : (
        <Link className={buttonClass(daycare ? 'secondary' : 'primary') + ' w-full sm:w-auto'} to={`/family?rerank=${encodeURIComponent(child.childId)}`}>
          {t('apply.changeRanking', 'Add daycares to {{child}}’s ranking', { child: child.name })}
        </Link>
      )}
    </div>
  )
}
