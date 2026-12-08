const EXPECT_TTL_MS = 15000
const CLONE_INTERACTION_TTL_MS = 3000
const EMPTY_TRAY_TTL_MS = 300000
const POS_EPSILON = 0.001

interface PendingMoveExpectation {
  x: number
  y: number
  expiresAt: number
}

interface PendingActiveExpectation {
  active: boolean
  expiresAt: number
}

interface PendingAngleExpectation {
  angle: number
  expiresAt: number
}

interface EmptyClonedTrayOrigin {
  x: number
  y: number
  expiresAt: number
}

const pendingMoves = new Map<string, PendingMoveExpectation[]>()
const pendingActives = new Map<string, PendingActiveExpectation[]>()
const pendingAngles = new Map<string, PendingAngleExpectation[]>()
const programmaticCreatedTokens = new Map<string, number>()
const clonedInteractionSuppressed = new Map<string, number>()
const emptyClonedTrayOrigins = new Map<string, EmptyClonedTrayOrigin>()

let activeProgrammaticCreateScopes = 0

export function beginProgrammaticTokenCreateScope(): () => void {
  activeProgrammaticCreateScopes++
  let ended = false
  return () => {
    if (ended) return
    ended = true
    activeProgrammaticCreateScopes = Math.max(0, activeProgrammaticCreateScopes - 1)
  }
}

export function isProgrammaticTokenCreateActive(): boolean {
  return activeProgrammaticCreateScopes > 0
}

export function markProgrammaticTokenCreated(
  tokenId: string | undefined | null,
  now = Date.now()
): void {
  if (!tokenId) return
  programmaticCreatedTokens.set(tokenId, now + EXPECT_TTL_MS)
}

export function isProgrammaticCreatedToken(
  tokenId: string,
  now = Date.now()
): boolean {
  const exp = programmaticCreatedTokens.get(tokenId)
  if (!exp) return false
  if (exp <= now) {
    programmaticCreatedTokens.delete(tokenId)
    return false
  }
  return true
}

export function markClonedTokenInteractionSuppressed(
  tokenId: string | undefined | null,
  ttlMs = CLONE_INTERACTION_TTL_MS,
  now = Date.now()
): void {
  if (!tokenId) return
  clonedInteractionSuppressed.set(tokenId, now + ttlMs)
}

export function isClonedTokenInteractionSuppressed(
  tokenId: string,
  now = Date.now()
): boolean {
  const exp = clonedInteractionSuppressed.get(tokenId)
  if (!exp) return false
  if (exp <= now) {
    clonedInteractionSuppressed.delete(tokenId)
    return false
  }
  return true
}

export function markEmptyClonedTrayOrigin(
  trayId: string | undefined | null,
  x: number,
  y: number,
  now = Date.now()
): void {
  if (!trayId) return
  emptyClonedTrayOrigins.set(trayId, {
    x,
    y,
    expiresAt: now + EMPTY_TRAY_TTL_MS
  })
}

export function shouldSuppressClonedTrayChildCapture(
  trayId: string,
  trayX: number,
  trayY: number,
  now = Date.now()
): boolean {
  const origin = emptyClonedTrayOrigins.get(trayId)
  if (!origin) return false
  if (origin.expiresAt <= now) {
    emptyClonedTrayOrigins.delete(trayId)
    return false
  }
  return (
    Math.abs(trayX - origin.x) < POS_EPSILON &&
    Math.abs(trayY - origin.y) < POS_EPSILON
  )
}

export function clearEmptyClonedTrayOriginIfMoved(
  trayId: string,
  curX: number,
  curY: number
): void {
  const origin = emptyClonedTrayOrigins.get(trayId)
  if (!origin) return
  if (
    Math.abs(curX - origin.x) >= POS_EPSILON ||
    Math.abs(curY - origin.y) >= POS_EPSILON
  ) {
    emptyClonedTrayOrigins.delete(trayId)
  }
}

export function expectProgrammaticTokenMove(
  tokenId: string,
  x: number,
  y: number,
  now = Date.now()
): void {
  if (!tokenId) return
  const existing = (pendingMoves.get(tokenId) || [])
    .filter((item) => item.expiresAt > now)
    .slice(-12)
  existing.push({ x, y, expiresAt: now + EXPECT_TTL_MS })
  pendingMoves.set(tokenId, existing)
}

export function consumeExpectedTokenMove(
  tokenId: string,
  x: number,
  y: number,
  now = Date.now()
): boolean {
  const list = pendingMoves.get(tokenId)
  if (!list || list.length === 0) return false

  const activeList = list.filter((item) => item.expiresAt > now)
  const matchIdx = activeList.findIndex(
    (item) => Math.abs(item.x - x) < POS_EPSILON && Math.abs(item.y - y) < POS_EPSILON
  )

  if (matchIdx === -1) {
    if (activeList.length === 0) pendingMoves.delete(tokenId)
    else pendingMoves.set(tokenId, activeList)
    return false
  }

  const remaining = activeList.slice(matchIdx + 1)
  if (remaining.length === 0) pendingMoves.delete(tokenId)
  else pendingMoves.set(tokenId, remaining)
  return true
}

export function getLatestExpectedTokenBase(
  tokenId: string,
  now = Date.now()
): { x: number; y: number } | null {
  const list = pendingMoves.get(tokenId)
  if (!list || list.length === 0) return null
  const activeList = list.filter((item) => item.expiresAt > now)
  if (activeList.length === 0) {
    pendingMoves.delete(tokenId)
    return null
  }
  pendingMoves.set(tokenId, activeList)
  const latest = activeList[activeList.length - 1]
  return { x: latest.x, y: latest.y }
}

export function deleteExpectedTokenMove(tokenId: string): void {
  pendingMoves.delete(tokenId)
}

export function expectProgrammaticTokenActive(
  tokenId: string,
  active: boolean,
  now = Date.now()
): void {
  if (!tokenId) return
  const existing = (pendingActives.get(tokenId) || [])
    .filter((item) => item.expiresAt > now)
    .slice(-8)
  existing.push({ active, expiresAt: now + EXPECT_TTL_MS })
  pendingActives.set(tokenId, existing)
}

export function consumeExpectedTokenActive(
  tokenId: string,
  active: boolean,
  now = Date.now()
): boolean {
  const list = pendingActives.get(tokenId)
  if (!list || list.length === 0) return false

  const activeList = list.filter((item) => item.expiresAt > now)
  const matchIdx = activeList.findIndex((item) => item.active === active)
  if (matchIdx === -1) {
    if (activeList.length === 0) pendingActives.delete(tokenId)
    else pendingActives.set(tokenId, activeList)
    return false
  }

  const remaining = activeList.slice(matchIdx + 1)
  if (remaining.length === 0) pendingActives.delete(tokenId)
  else pendingActives.set(tokenId, remaining)
  return true
}

export function expectProgrammaticTokenAngle(
  tokenId: string,
  angle: number,
  now = Date.now()
): void {
  if (!tokenId || !Number.isFinite(angle)) return
  const existing = (pendingAngles.get(tokenId) || [])
    .filter((item) => item.expiresAt > now)
    .slice(-8)
  existing.push({ angle, expiresAt: now + EXPECT_TTL_MS })
  pendingAngles.set(tokenId, existing)
}

export function consumeExpectedTokenAngle(
  tokenId: string,
  angle: number,
  now = Date.now()
): boolean {
  const list = pendingAngles.get(tokenId)
  if (!list || list.length === 0) return false

  const activeList = list.filter((item) => item.expiresAt > now)
  const norm = (a: number) => ((a % 360) + 360) % 360
  const targetNorm = norm(angle)
  const matchIdx = activeList.findIndex(
    (item) => Math.abs(norm(item.angle) - targetNorm) < POS_EPSILON
  )
  if (matchIdx === -1) {
    if (activeList.length === 0) pendingAngles.delete(tokenId)
    else pendingAngles.set(tokenId, activeList)
    return false
  }

  const remaining = activeList.slice(matchIdx + 1)
  if (remaining.length === 0) pendingAngles.delete(tokenId)
  else pendingAngles.set(tokenId, remaining)
  return true
}

export function clearAllSyncExpectations(): void {
  pendingMoves.clear()
  pendingActives.clear()
  pendingAngles.clear()
  programmaticCreatedTokens.clear()
  clonedInteractionSuppressed.clear()
  emptyClonedTrayOrigins.clear()
  activeProgrammaticCreateScopes = 0
}
