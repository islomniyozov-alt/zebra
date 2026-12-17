import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { Role } from '@/generated/prisma/enums'
import { grantableRoles, roleChoicesFor } from '@/lib/users'

// TMS §6.11 v11.70 (owner's bug report 2026-12-17): the roles Admin → Users
// offers are the Role enum minus named exclusions. The expected lists are
// built here from the generated enum, not from `grantableRoles`, so a role
// added to the schema and left out of the form fails this file by name.

const ENUM = Object.values(Role)
const minus = (...excluded: string[]) =>
  ENUM.filter((role) => !excluded.includes(role)).sort()

describe('the role options equal the enum minus the exclusions', () => {
  it('the enum is the whole set, OFFICE included', () => {
    expect(ENUM).toContain('OFFICE')
    expect(ENUM.length).toBeGreaterThan(0)
  })

  it('New user, by an OWNER: every role', () => {
    expect([...grantableRoles('OWNER')].sort()).toEqual(minus())
  })

  it('New user, by an ADMIN: every role but OWNER', () => {
    expect([...grantableRoles('ADMIN')].sort()).toEqual(minus('OWNER'))
  })

  it('role change, by an OWNER: every role but DRIVER', () => {
    const choices = roleChoicesFor(
      { userId: 'me', role: 'OWNER' },
      { id: 'x', role: 'DISPATCHER' },
    )!
    expect([...choices].sort()).toEqual(minus('DRIVER'))
  })

  it('role change, by an ADMIN: every role but OWNER and DRIVER', () => {
    const choices = roleChoicesFor(
      { userId: 'me', role: 'ADMIN' },
      { id: 'x', role: 'DISPATCHER' },
    )!
    expect([...choices].sort()).toEqual(minus('OWNER', 'DRIVER'))
  })

  it('DRIVER is drawn last on New user', () => {
    expect(grantableRoles('OWNER').at(-1)).toBe('DRIVER')
  })

  it('the two screens draw their options from these functions', () => {
    const page = readFileSync('src/app/(app)/users/new/page.tsx', 'utf8')
    expect(page).toMatch(/const roles = grantableRoles\(actorRole\)\.map\(/)
    const list = readFileSync('src/app/(app)/users/page.tsx', 'utf8')
    expect(list).toMatch(
      /roleChoicesFor\(actor, \{ id: row\.id, role: row\.role \}\)/,
    )
  })
})
