import { describe, expect, it } from 'vitest'
import { newRequestKey } from './requestKey'

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
// No randomUUID(), as on the demo over plain http.
const insecure = { getRandomValues: <T extends ArrayBufferView | null>(a: T) => crypto.getRandomValues(a) }

describe('newRequestKey', () => {
  it('is a version 4 UUID (the server column is uuid), different every time, with or without randomUUID()', () => {
    for (const k of [newRequestKey(), newRequestKey(insecure)]) expect(k).toMatch(UUID_V4)
    const many = new Set(Array.from({ length: 50 }, () => newRequestKey(insecure)))
    expect(many.size).toBe(50)
  })
})
