import type { BoardToken, ContainerLayoutConfig } from "./types"

export const LAYOUT_GRID_PX = 24
const BOUND_EPS = 0.01
const OVERLAP_EPS = 0.05

export type QuantizedAngle = 0 | 90 | 180 | 270
export type AxisDirection = "+x" | "-x" | "+y" | "-y"

export interface GridRect {
  left: number
  top: number
  right: number
  bottom: number
  width: number
  height: number
}

export interface NormalizedContainerLayoutConfig {
  maxItems: number
  offsetTop: number
  offsetLeft: number
  offsetRight: number
  offsetBottom: number
  gapX: number
  gapY: number
  flow: "row" | "col"
  overflowPolicy: "reject" | "adjacent"
}

export interface ContainerGeometry {
  outerRect: GridRect
  innerRect: GridRect
  quantizedAngle: QuantizedAngle
  nonOrthogonalWarning: boolean
  worldGapX: number
  worldGapY: number
  primaryDir: AxisDirection
  secondaryDir: AxisDirection
}

export function roundGridCoord(v: number): number {
  return Math.round(v * 100) / 100
}

/**
 * 코코포리아 토큰의 회전 각도(도 단위)를 가장 가까운 90° 배수(0 | 90 | 180 | 270)로 양자화합니다.
 */
export function quantizeAngle90(angle?: number): {
  quantized: QuantizedAngle
  nonOrthogonalWarning: boolean
} {
  const raw = typeof angle === "number" && Number.isFinite(angle) ? angle : 0
  const normalized = ((raw % 360) + 360) % 360
  const snapped = (Math.round(normalized / 90) * 90) % 360
  const diff = Math.abs(normalized - snapped)
  const circularDiff = Math.min(diff, 360 - diff)
  return {
    quantized: snapped as QuantizedAngle,
    nonOrthogonalWarning: circularDiff > 0.5
  }
}

/**
 * 여러 레이어(스키마 기본값 -> 인스턴스 오버라이드 -> 호출 옵션)의 컨테이너 레이아웃 설정을 병합·정규화합니다.
 */
export function mergeContainerLayoutConfig(
  ...configs: Array<ContainerLayoutConfig | undefined | null>
): NormalizedContainerLayoutConfig {
  const merged: ContainerLayoutConfig = {}
  for (const cfg of configs) {
    if (!cfg) continue
    if (cfg.maxItems !== undefined) merged.maxItems = cfg.maxItems
    if (cfg.offsetTop !== undefined) merged.offsetTop = cfg.offsetTop
    if (cfg.offsetLeft !== undefined) merged.offsetLeft = cfg.offsetLeft
    if (cfg.offsetRight !== undefined) merged.offsetRight = cfg.offsetRight
    if (cfg.offsetBottom !== undefined) merged.offsetBottom = cfg.offsetBottom
    if (cfg.gapX !== undefined) merged.gapX = cfg.gapX
    if (cfg.gapY !== undefined) merged.gapY = cfg.gapY
    if (cfg.flow !== undefined) merged.flow = cfg.flow
    if (cfg.overflowPolicy !== undefined) merged.overflowPolicy = cfg.overflowPolicy
  }

  const nonNeg = (v: number | undefined, fallback = 0) =>
    typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : fallback

  return {
    maxItems:
      typeof merged.maxItems === "number" && Number.isFinite(merged.maxItems) && merged.maxItems > 0
        ? Math.floor(merged.maxItems)
        : 0,
    offsetTop: nonNeg(merged.offsetTop, 0),
    offsetLeft: nonNeg(merged.offsetLeft, 0),
    offsetRight: nonNeg(merged.offsetRight, 0),
    offsetBottom: nonNeg(merged.offsetBottom, 0),
    gapX: nonNeg(merged.gapX, 0),
    gapY: nonNeg(merged.gapY, 0),
    flow: merged.flow === "col" ? "col" : "row",
    overflowPolicy: merged.overflowPolicy === "adjacent" ? "adjacent" : "reject"
  }
}

/**
 * 토큰의 중심 피벗(x + W/2, y + H/2) 기준 90° 양자화 유효 외곽 사각형(통일 그리드 단위)을 계산합니다.
 */
export function getTokenEffectiveGridRect(
  token: Pick<BoardToken, "type" | "x" | "y" | "width" | "height" | "angle">
): GridRect & {
  cx: number
  cy: number
  rawWidth: number
  rawHeight: number
  quantizedAngle: QuantizedAngle
  nonOrthogonalWarning: boolean
} {
  const rawW = token.width || (token.type === "roomCharacter" ? 4 : 2)
  const rawH = token.height || (token.type === "roomCharacter" ? 4 : 2)
  const rawLeft = token.type === "roomCharacter" ? token.x / LAYOUT_GRID_PX : token.x
  const rawTop = token.type === "roomCharacter" ? token.y / LAYOUT_GRID_PX : token.y
  const cx = rawLeft + rawW / 2
  const cy = rawTop + rawH / 2

  const { quantized, nonOrthogonalWarning } = quantizeAngle90(token.angle)
  const swapped = quantized === 90 || quantized === 270
  const effW = swapped ? rawH : rawW
  const effH = swapped ? rawW : rawH

  const left = cx - effW / 2
  const top = cy - effH / 2
  return {
    left,
    top,
    right: left + effW,
    bottom: top + effH,
    width: effW,
    height: effH,
    cx,
    cy,
    rawWidth: rawW,
    rawHeight: rawH,
    quantizedAngle: quantized,
    nonOrthogonalWarning
  }
}

/**
 * 유효(회전 후) 외곽 사각형의 좌상단(그리드 단위)을 해당 토큰의 Firestore 패치 좌표(x, y)로 역변환합니다.
 */
export function effectiveGridTopLeftToTokenCoords(
  token: Pick<BoardToken, "type" | "width" | "height" | "angle">,
  targetEffectiveLeft: number,
  targetEffectiveTop: number
): { x: number; y: number } {
  const rawW = token.width || (token.type === "roomCharacter" ? 4 : 2)
  const rawH = token.height || (token.type === "roomCharacter" ? 4 : 2)
  const { quantized } = quantizeAngle90(token.angle)
  const swapped = quantized === 90 || quantized === 270
  const effW = swapped ? rawH : rawW
  const effH = swapped ? rawW : rawH

  const cx = targetEffectiveLeft + effW / 2
  const cy = targetEffectiveTop + effH / 2
  const rawLeft = cx - rawW / 2
  const rawTop = cy - rawH / 2

  if (token.type === "roomCharacter") {
    return {
      x: Math.round(rawLeft * LAYOUT_GRID_PX),
      y: Math.round(rawTop * LAYOUT_GRID_PX)
    }
  }
  return {
    x: roundGridCoord(rawLeft),
    y: roundGridCoord(rawTop)
  }
}

/**
 * 90° 회전이 반영된 컨테이너의 유효 외곽/내부 사각형 및 진행 축을 산출합니다.
 * - 0°:   margins (T, L, R, B), row: +x -> +y, col: +y -> +x
 * - 90°:  margins (L, B, T, R), row: +y -> -x, col: -x -> +y
 * - 180°: margins (B, R, L, T), row: -x -> -y, col: -y -> -x
 * - 270°: margins (R, T, B, L), row: -y -> +x, col: +x -> -y
 */
export function computeContainerGeometry(
  containerToken: Pick<BoardToken, "type" | "x" | "y" | "width" | "height" | "angle">,
  config: NormalizedContainerLayoutConfig
): ContainerGeometry {
  const eff = getTokenEffectiveGridRect(containerToken)
  const outerRect: GridRect = {
    left: eff.left,
    top: eff.top,
    right: eff.right,
    bottom: eff.bottom,
    width: eff.width,
    height: eff.height
  }

  const T = config.offsetTop
  const L = config.offsetLeft
  const R = config.offsetRight
  const B = config.offsetBottom

  let mTop: number
  let mLeft: number
  let mRight: number
  let mBottom: number
  let primaryDir: AxisDirection
  let secondaryDir: AxisDirection

  switch (eff.quantizedAngle) {
    case 90:
      mTop = L
      mLeft = B
      mRight = T
      mBottom = R
      primaryDir = config.flow === "col" ? "-x" : "+y"
      secondaryDir = config.flow === "col" ? "+y" : "-x"
      break
    case 180:
      mTop = B
      mLeft = R
      mRight = L
      mBottom = T
      primaryDir = config.flow === "col" ? "-y" : "-x"
      secondaryDir = config.flow === "col" ? "-x" : "-y"
      break
    case 270:
      mTop = R
      mLeft = T
      mRight = B
      mBottom = L
      primaryDir = config.flow === "col" ? "+x" : "-y"
      secondaryDir = config.flow === "col" ? "-y" : "+x"
      break
    case 0:
    default:
      mTop = T
      mLeft = L
      mRight = R
      mBottom = B
      primaryDir = config.flow === "col" ? "+y" : "+x"
      secondaryDir = config.flow === "col" ? "+x" : "+y"
      break
  }

  const swapped = eff.quantizedAngle === 90 || eff.quantizedAngle === 270
  const worldGapX = swapped ? config.gapY : config.gapX
  const worldGapY = swapped ? config.gapX : config.gapY

  const innerLeft = outerRect.left + mLeft
  const innerTop = outerRect.top + mTop
  const innerRight = outerRect.right - mRight
  const innerBottom = outerRect.bottom - mBottom

  const innerRect: GridRect = {
    left: innerLeft,
    top: innerTop,
    right: innerRight,
    bottom: innerBottom,
    width: Math.max(0, innerRight - innerLeft),
    height: Math.max(0, innerBottom - innerTop)
  }

  return {
    outerRect,
    innerRect,
    quantizedAngle: eff.quantizedAngle,
    nonOrthogonalWarning: eff.nonOrthogonalWarning,
    worldGapX,
    worldGapY,
    primaryDir,
    secondaryDir
  }
}

export function rectsOverlap(a: GridRect, b: GridRect, eps = OVERLAP_EPS): boolean {
  return (
    a.left < b.right - eps &&
    a.right > b.left + eps &&
    a.top < b.bottom - eps &&
    a.bottom > b.top + eps
  )
}

function makeRect(left: number, top: number, width: number, height: number): GridRect {
  return {
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height
  }
}

function buildAxisPositions(
  minCoord: number,
  maxCoord: number,
  itemSpan: number,
  step: number,
  positive: boolean
): number[] {
  const safeStep = Math.max(0.25, step)
  const positions: number[] = []
  const maxIterations = 256
  if (positive) {
    for (let i = 0; i < maxIterations; i++) {
      const pos = minCoord + i * safeStep
      if (pos + itemSpan > maxCoord + BOUND_EPS) break
      positions.push(roundGridCoord(pos))
    }
  } else {
    for (let i = 0; i < maxIterations; i++) {
      const pos = maxCoord - itemSpan - i * safeStep
      if (pos < minCoord - BOUND_EPS) break
      positions.push(roundGridCoord(pos))
    }
  }
  return positions
}

function hasCollision(
  cand: GridRect,
  occupied: GridRect[],
  padX = 0,
  padY = 0
): boolean {
  for (const occ of occupied) {
    const padded: GridRect =
      padX > 0 || padY > 0
        ? {
            left: occ.left - padX,
            top: occ.top - padY,
            right: occ.right + padX,
            bottom: occ.bottom + padY,
            width: occ.width + padX * 2,
            height: occ.height + padY * 2
          }
        : occ
    if (rectsOverlap(cand, padded)) {
      return true
    }
  }
  return false
}

/**
 * innerRect 내부에서 primaryDir -> secondaryDir 순서로 기존 자식과 겹치지 않는 첫 슬롯 좌표를 탐색합니다.
 */
export function findFreeSlotInInnerRect(
  geom: ContainerGeometry,
  itemW: number,
  itemH: number,
  occupiedRects: GridRect[]
): GridRect | null {
  const { innerRect, worldGapX, worldGapY, primaryDir, secondaryDir } = geom
  if (innerRect.width + BOUND_EPS < itemW || innerRect.height + BOUND_EPS < itemH) {
    return null
  }

  const primaryIsX = primaryDir === "+x" || primaryDir === "-x"
  const primaryPositive = primaryDir === "+x" || primaryDir === "+y"
  const secondaryPositive = secondaryDir === "+x" || secondaryDir === "+y"

  const scanWithSteps = (stepX: number, stepY: number, respectGap: boolean): GridRect | null => {
    const xs = buildAxisPositions(
      innerRect.left,
      innerRect.right,
      itemW,
      stepX,
      primaryIsX ? primaryPositive : secondaryPositive
    )
    const ys = buildAxisPositions(
      innerRect.top,
      innerRect.bottom,
      itemH,
      stepY,
      primaryIsX ? secondaryPositive : primaryPositive
    )

    const padX = respectGap ? Math.max(0, worldGapX - OVERLAP_EPS) : 0
    const padY = respectGap ? Math.max(0, worldGapY - OVERLAP_EPS) : 0

    if (primaryIsX) {
      for (const y of ys) {
        for (const x of xs) {
          const cand = makeRect(x, y, itemW, itemH)
          if (!hasCollision(cand, occupiedRects, padX, padY)) {
            return cand
          }
        }
      }
    } else {
      for (const x of xs) {
        for (const y of ys) {
          const cand = makeRect(x, y, itemW, itemH)
          if (!hasCollision(cand, occupiedRects, padX, padY)) {
            return cand
          }
        }
      }
    }
    return null
  }

  // 1차: 정렬된 그리드 슬롯 스캔 (itemSize + gap 단위)
  const gridSlot = scanWithSteps(itemW + worldGapX, itemH + worldGapY, false)
  if (gridSlot) return gridSlot

  // 2차: 기존 자식이 미세하게 어긋나 있거나 이종 크기일 때 0.5칸 단위 탐색 (간격 유지 우선)
  const fineStep = 0.5
  if (worldGapX > 0 || worldGapY > 0) {
    const fineWithGap = scanWithSteps(fineStep, fineStep, true)
    if (fineWithGap) return fineWithGap
  }
  return scanWithSteps(fineStep, fineStep, false)
}

/**
 * overflowPolicy === "adjacent" 일 때 컨테이너 outerRect 바깥 인접 영역에서 겹치지 않는 슬롯을 찾습니다.
 */
export function findAdjacentOverflowSlot(
  geom: ContainerGeometry,
  itemW: number,
  itemH: number,
  occupiedRects: GridRect[]
): GridRect {
  const { outerRect, worldGapX, worldGapY, primaryDir, secondaryDir } = geom
  const stepX = Math.max(0.25, itemW + worldGapX)
  const stepY = Math.max(0.25, itemH + worldGapY)

  const primaryIsX = primaryDir === "+x" || primaryDir === "-x"
  const primaryPositive = primaryDir === "+x" || primaryDir === "+y"

  const maxBands = 24
  if (primaryIsX) {
    const spanMin = outerRect.left
    const spanMax = Math.max(outerRect.right, outerRect.left + itemW)
    const xs = buildAxisPositions(spanMin, spanMax, itemW, stepX, primaryPositive)
    const fallbackXs = xs.length > 0 ? xs : [roundGridCoord(outerRect.left)]
    const dirSign = secondaryDir === "-y" ? -1 : 1
    const baseY =
      dirSign > 0
        ? outerRect.bottom + worldGapY
        : outerRect.top - worldGapY - itemH

    for (let band = 0; band < maxBands; band++) {
      const y = roundGridCoord(baseY + dirSign * band * stepY)
      for (const x of fallbackXs) {
        const cand = makeRect(x, y, itemW, itemH)
        if (!hasCollision(cand, occupiedRects)) {
          return cand
        }
      }
    }
    return makeRect(fallbackXs[0], roundGridCoord(baseY), itemW, itemH)
  } else {
    const spanMin = outerRect.top
    const spanMax = Math.max(outerRect.bottom, outerRect.top + itemH)
    const ys = buildAxisPositions(spanMin, spanMax, itemH, stepY, primaryPositive)
    const fallbackYs = ys.length > 0 ? ys : [roundGridCoord(outerRect.top)]
    const dirSign = secondaryDir === "-x" ? -1 : 1
    const baseX =
      dirSign > 0
        ? outerRect.right + worldGapX
        : outerRect.left - worldGapX - itemW

    for (let band = 0; band < maxBands; band++) {
      const x = roundGridCoord(baseX + dirSign * band * stepX)
      for (const y of fallbackYs) {
        const cand = makeRect(x, y, itemW, itemH)
        if (!hasCollision(cand, occupiedRects)) {
          return cand
        }
      }
    }
    return makeRect(roundGridCoord(baseX), fallbackYs[0], itemW, itemH)
  }
}

/**
 * 컨테이너 내부 자식 토큰 배열에 대해 깔끔한 격자 재정렬 좌표를 일괄 산출합니다.
 */
export function computeContainerArrangement(
  containerToken: Pick<BoardToken, "type" | "x" | "y" | "width" | "height" | "angle">,
  children: BoardToken[],
  config: NormalizedContainerLayoutConfig
): {
  geom: ContainerGeometry
  placements: Array<{
    token: BoardToken
    x: number
    y: number
    overflowed: boolean
  }>
  arrangedCount: number
  overflowCount: number
} {
  const geom = computeContainerGeometry(containerToken, config)
  const placedInsideRects: GridRect[] = []
  const placedOverflowRects: GridRect[] = []
  const placements: Array<{
    token: BoardToken
    x: number
    y: number
    overflowed: boolean
  }> = []

  let arrangedCount = 0
  let overflowCount = 0

  for (const child of children) {
    const childEff = getTokenEffectiveGridRect(child)
    const hitMaxItems = config.maxItems > 0 && arrangedCount >= config.maxItems

    const innerSlot = hitMaxItems
      ? null
      : findFreeSlotInInnerRect(geom, childEff.width, childEff.height, placedInsideRects)

    if (innerSlot) {
      placedInsideRects.push(innerSlot)
      const coords = effectiveGridTopLeftToTokenCoords(child, innerSlot.left, innerSlot.top)
      placements.push({
        token: child,
        x: coords.x,
        y: coords.y,
        overflowed: false
      })
      arrangedCount++
    } else {
      overflowCount++
      if (config.overflowPolicy === "adjacent") {
        const adjSlot = findAdjacentOverflowSlot(geom, childEff.width, childEff.height, [
          ...placedInsideRects,
          ...placedOverflowRects
        ])
        placedOverflowRects.push(adjSlot)
        const coords = effectiveGridTopLeftToTokenCoords(child, adjSlot.left, adjSlot.top)
        placements.push({
          token: child,
          x: coords.x,
          y: coords.y,
          overflowed: true
        })
      }
    }
  }

  return {
    geom,
    placements,
    arrangedCount,
    overflowCount
  }
}
