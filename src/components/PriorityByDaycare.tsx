import type { FormField, PerDaycareCriterion } from '../domain/types'
import { Checkbox } from './ui'

export type PerDaycareAnswers = Record<PerDaycareCriterion, string[]>
export const NO_ANSWERS: PerDaycareAnswers = { sibling: [], staffChild: [], neighbourhood: [] }

// The priority questions that are about one daycare (W-1): a brother or
// sister there, a parent working there, living in its neighbourhood. One
// fieldset per question, labelled by the IT-managed form, with a tick per
// daycare. Used by the apply page (every ranked daycare) and the re-rank
// dialog (the daycares being added).
export function PriorityByDaycare({
  fields,
  daycares,
  answers,
  onChange,
  disabled,
}: {
  fields: FormField[]
  daycares: { id: string; name: string }[]
  answers: PerDaycareAnswers
  onChange: (next: PerDaycareAnswers) => void
  disabled?: boolean
}) {
  return (
    <div className="space-y-4">
      {fields.map((f) => {
        const k = f.id as PerDaycareCriterion
        return (
          <fieldset key={f.id}>
            <legend className="mb-1 text-base font-medium text-slate-800">{f.label}</legend>
            {daycares.map((d) => (
              <Checkbox
                key={d.id}
                label={d.name}
                checked={answers[k].includes(d.id)}
                disabled={disabled}
                onChange={(e) =>
                  onChange({ ...answers, [k]: e.target.checked ? [...answers[k].filter((x) => x !== d.id), d.id] : answers[k].filter((x) => x !== d.id) })
                }
              />
            ))}
          </fieldset>
        )
      })}
    </div>
  )
}
