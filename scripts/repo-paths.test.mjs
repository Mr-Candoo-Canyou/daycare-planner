// macOS and Windows file systems ignore letter case by default, so two paths
// that differ only in case can't both be checked out there, and an import
// such as './Freshness' can resolve to the wrong one (found by review,
// 2026-12-25: Freshness.tsx next to freshness.ts broke dev and build there).
// Plain JavaScript outside src/, since the app's TypeScript has no Node types.
import { describe, it, expect } from 'vitest'
import { readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

describe('repository paths', () => {
  it('has no two paths that differ only in letter case', () => {
    const root = join(dirname(fileURLToPath(import.meta.url)), '..')
    const skip = new Set(['node_modules', '.git', 'dist'])
    const seen = new Map()
    const clashes = []
    const walk = (dir, rel) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (skip.has(entry.name)) continue
        const path = rel ? `${rel}/${entry.name}` : entry.name
        const other = seen.get(path.toLowerCase())
        if (other) clashes.push(`${other} / ${path}`)
        else seen.set(path.toLowerCase(), path)
        if (entry.isDirectory()) walk(join(dir, entry.name), path)
      }
    }
    walk(root, '')
    expect(clashes).toEqual([])
  })
})
