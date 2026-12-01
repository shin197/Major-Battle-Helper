import React, { useEffect, useMemo, useState } from "react"
import { createPortal } from "react-dom"

import {
  BUFF_CATALOG,
  type BuffCatalogEntry,
  type BuffCategory
} from "~major-battle/data/buffs.generated"
import {
  BUFF_CATEGORY_COLORS,
  getAccurateBoardZoomInfo,
  spawnBuffToken
} from "~major-battle/hud/buff-spawner"
import { toggleFavoriteBuff } from "~major-battle/room-state"
import { showToast } from "~utils/isolated/toast"

export interface BuffsTabProps {
  favoriteBuffs: string[]
  onRefresh: () => Promise<void>
}

const ALL_CATEGORIES: Array<"전체" | BuffCategory> = [
  "전체",
  "버프",
  "디버프",
  "상태",
  "스탯",
  "패시브"
]

// 이미지가 존재하는 요소만 검색/노출
const SEARCHABLE_BUFFS: readonly BuffCatalogEntry[] = BUFF_CATALOG.filter(
  (item) => Boolean(item.imageUrl && item.imageUrl.trim())
)

interface BuffDragState {
  entry: BuffCatalogEntry
  startX: number
  startY: number
  x: number
  y: number
  scale: number
  active: boolean
}

export function BuffsTab({ favoriteBuffs, onRefresh }: BuffsTabProps) {
  const [query, setQuery] = useState("")
  const [categoryFilter, setCategoryFilter] = useState<"전체" | BuffCategory>(
    "전체"
  )
  const [onlyFavorites, setOnlyFavorites] = useState(false)
  const [paletteView, setPaletteView] = useState(false)
  // 기본값 false = 마커 패널(roomMarker), 체크 시 true = 스크린 토큰(roomItem)
  const [asScreenToken, setAsScreenToken] = useState(false)
  const [busyName, setBusyName] = useState<string | null>(null)

  // 낙관적 즐겨찾기 상태
  const [localFavorites, setLocalFavorites] = useState<string[]>(favoriteBuffs)
  useEffect(() => {
    setLocalFavorites(favoriteBuffs)
  }, [favoriteBuffs])

  const favoriteSet = useMemo(() => new Set(localFavorites), [localFavorites])

  const [dragState, setDragState] = useState<BuffDragState | null>(null)

  const categoryCounts = useMemo(() => {
    const counts: Record<string, number> = { 전체: SEARCHABLE_BUFFS.length }
    for (const item of SEARCHABLE_BUFFS) {
      counts[item.category] = (counts[item.category] || 0) + 1
    }
    return counts
  }, [])

  const validFavoriteCount = useMemo(
    () => SEARCHABLE_BUFFS.filter((b) => favoriteSet.has(b.name)).length,
    [favoriteSet]
  )

  const filteredBuffs = useMemo(() => {
    const q = query.trim().toLowerCase()
    return SEARCHABLE_BUFFS.filter((item) => {
      if (onlyFavorites && !favoriteSet.has(item.name)) {
        return false
      }
      if (categoryFilter !== "전체" && item.category !== categoryFilter) {
        return false
      }
      if (!q) return true
      return (
        item.name.toLowerCase().includes(q) ||
        item.effect.toLowerCase().includes(q)
      )
    })
  }, [query, categoryFilter, onlyFavorites, favoriteSet])

  const executeSpawn = async (
    entry: BuffCatalogEntry,
    dropPoint?: { clientX: number; clientY: number }
  ) => {
    if (busyName) return
    setBusyName(entry.name)
    try {
      await spawnBuffToken(entry, {
        dropClientPoint: dropPoint || null,
        asScreenToken
      })
      showToast(
        `✨ [${entry.name}] ${asScreenToken ? "스크린 토큰" : "마커 패널"} 추가됨`
      )
    } catch (err: any) {
      showToast(`❌ ${err?.message || "버프 토큰 생성에 실패했습니다."}`)
    } finally {
      setBusyName(null)
    }
  }

  const handleToggleFavorite = async (
    buffName: string,
    e: React.MouseEvent<HTMLElement>
  ) => {
    e.preventDefault()
    e.stopPropagation()

    setLocalFavorites((prev) =>
      prev.includes(buffName)
        ? prev.filter((n) => n !== buffName)
        : [...prev, buffName]
    )

    try {
      await toggleFavoriteBuff(buffName)
      await onRefresh()
    } catch (err: any) {
      setLocalFavorites(favoriteBuffs)
      showToast(`❌ ${err?.message || "즐겨찾기 저장에 실패했습니다."}`)
    }
  }

  const startImageDrag = (
    entry: BuffCatalogEntry,
    e: React.PointerEvent<HTMLElement>
  ) => {
    if (e.button !== 0) return
    e.preventDefault()
    const { scale } = getAccurateBoardZoomInfo()
    setDragState({
      entry,
      startX: e.clientX,
      startY: e.clientY,
      x: e.clientX,
      y: e.clientY,
      scale,
      active: false
    })
  }

  // 이미지 드래그 앤 드롭 → 보드 배치 핸들러
  useEffect(() => {
    if (!dragState) return

    const onMove = (e: PointerEvent) => {
      const moved =
        Math.hypot(e.clientX - dragState.startX, e.clientY - dragState.startY) > 4
      const { scale } = getAccurateBoardZoomInfo()
      setDragState((prev) =>
        prev
          ? {
            ...prev,
            x: e.clientX,
            y: e.clientY,
            scale,
            active: prev.active || moved
          }
          : null
      )
    }

    const onUp = (e: PointerEvent) => {
      const current = dragState
      setDragState(null)
      if (!current.active) return

      const elUnder = document.elementFromPoint(e.clientX, e.clientY)
      if (elUnder && elUnder.closest("#mbh-major-hud-root")) {
        return
      }
      void executeSpawn(current.entry, {
        clientX: e.clientX,
        clientY: e.clientY
      })
    }

    window.addEventListener("pointermove", onMove, true)
    window.addEventListener("pointerup", onUp, true)
    return () => {
      window.removeEventListener("pointermove", onMove, true)
      window.removeEventListener("pointerup", onUp, true)
    }
  }, [dragState, asScreenToken])

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
      <div className="mbh-hud-card">
        {/* 검색창 + 팔레트 뷰 토글 */}
        <div className="mbh-hud-row">
          <input
            className="mbh-hud-input"
            placeholder="🔍 버프 이름 · 효과 검색..."
            style={{ flex: 1 }}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {query && (
            <button
              type="button"
              className="mbh-hud-btn mbh-hud-btn-sm"
              onClick={() => setQuery("")}
            >
              초기화
            </button>
          )}
          <button
            type="button"
            className={`mbh-hud-btn mbh-hud-btn-sm ${paletteView ? "mbh-hud-btn-primary" : ""}`}
            title="이미지만 격자로 모아 보는 간소화 팔레트 뷰 전환"
            onClick={() => setPaletteView((v) => !v)}
          >
            ▦ 팔레트 뷰
          </button>
        </div>

        {/* 즐겨찾기 필터 + 카테고리 필터 */}
        <div className="mbh-hud-row" style={{ gap: "4px" }}>
          <button
            type="button"
            className={`mbh-hud-chip ${onlyFavorites ? "selected" : ""}`}
            style={
              onlyFavorites
                ? {
                  background: "rgba(245, 158, 11, 0.24)",
                  borderColor: "rgba(251, 191, 36, 0.65)",
                  color: "#fde68a"
                }
                : undefined
            }
            onClick={() => setOnlyFavorites((v) => !v)}
          >
            <span>★ 즐겨찾기</span>
            <span style={{ opacity: 0.8, fontSize: "10px" }}>
              {validFavoriteCount}
            </span>
          </button>

          {ALL_CATEGORIES.map((cat) => (
            <button
              key={cat}
              type="button"
              className={`mbh-hud-chip ${categoryFilter === cat ? "selected" : ""}`}
              onClick={() => setCategoryFilter(cat)}
            >
              <span>{cat}</span>
              <span style={{ opacity: 0.7, fontSize: "10px" }}>
                {categoryCounts[cat] || 0}
              </span>
            </button>
          ))}
        </div>

        {/* 생성 타입 옵션 체크박스 (기본: 마커 패널) */}
        <div
          className="mbh-hud-row"
          style={{ justifyContent: "space-between", fontSize: "11px" }}
        >
          <span className="mbh-hud-muted">
            결과 {filteredBuffs.length}건 ·{" "}
            {paletteView
              ? "아이콘을 드래그해 보드에 배치"
              : "이미지 드래그 배치 또는 [+ 추가] (0, 0)"}
          </span>

          <label
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "4px",
              cursor: "pointer"
            }}
            title="체크 시 스크린 토큰(roomItem), 해제 시 마커 패널(roomMarker)로 생성합니다"
          >
            <input
              type="checkbox"
              checked={asScreenToken}
              onChange={(e) => setAsScreenToken(e.target.checked)}
            />
            <span style={{ color: "#e2e8f0" }}>
              스크린 토큰으로 생성{" "}
              <span className="mbh-hud-muted">(기본: 마커)</span>
            </span>
          </label>
        </div>

        {/* 팔레트 뷰 vs 일반 카드 뷰 */}
        <div
          style={{
            maxHeight: "435px",
            overflowY: "auto",
            paddingRight: "2px"
          }}
        >
          {filteredBuffs.length === 0 ? (
            <div className="mbh-hud-muted" style={{ padding: "8px 2px" }}>
              조건에 맞는 버프 토큰이 없습니다.
            </div>
          ) : paletteView ? (
            <div className="mbh-hud-palette-grid">
              {filteredBuffs.map((entry) => {
                const isFav = favoriteSet.has(entry.name)
                return (
                  <div
                    key={`${entry.category}:${entry.name}`}
                    className="mbh-hud-palette-card"
                    title={`[${entry.category}] ${entry.name}${entry.effect ? `\n${entry.effect}` : ""}`}
                    onPointerDown={(e) => startImageDrag(entry, e)}
                  >
                    <img
                      src={entry.imageUrl}
                      alt={entry.name}
                      draggable={false}
                      loading="lazy"
                    />
                    <button
                      type="button"
                      className={`mbh-hud-fav-btn ${isFav && !onlyFavorites ? "is-fav" : ""}`}
                      title={isFav ? "즐겨찾기 해제" : "즐겨찾기 등록"}
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => void handleToggleFavorite(entry.name, e)}
                    >
                      {isFav && !onlyFavorites ? "★" : "☆"}
                    </button>
                  </div>
                )
              })}
            </div>
          ) : (
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                gap: "6px"
              }}
            >
              {filteredBuffs.map((entry) => {
                const catColor =
                  BUFF_CATEGORY_COLORS[entry.category] || "#475569"
                const isFav = favoriteSet.has(entry.name)

                return (
                  <div
                    key={`${entry.category}:${entry.name}`}
                    className="mbh-hud-buff-item"
                  >
                    <img
                      className="mbh-hud-buff-thumb"
                      src={entry.imageUrl}
                      alt={entry.name}
                      title="드래그하여 보드에 배치"
                      draggable={false}
                      loading="lazy"
                      style={{ cursor: "grab" }}
                      onPointerDown={(e) => startImageDrag(entry, e)}
                    />

                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div
                        className="mbh-hud-row"
                        style={{ justifyContent: "space-between", gap: "4px" }}
                      >
                        <div className="mbh-hud-row" style={{ gap: "5px" }}>
                          <span
                            style={{
                              fontWeight: 700,
                              color: "#f8fafc",
                              fontSize: "13px"
                            }}
                          >
                            {entry.name}
                          </span>
                          <span
                            className="mbh-hud-badge"
                            style={{
                              background: `${catColor}33`,
                              border: `1px solid ${catColor}88`,
                              color: "#f8fafc"
                            }}
                          >
                            {entry.category}
                          </span>
                        </div>

                        <div className="mbh-hud-row" style={{ gap: "4px" }}>
                          <button
                            type="button"
                            className={`mbh-hud-fav-btn ${isFav ? "is-fav" : ""}`}
                            title={isFav ? "즐겨찾기 해제" : "즐겨찾기 등록"}
                            onPointerDown={(e) => e.stopPropagation()}
                            onClick={(e) =>
                              void handleToggleFavorite(entry.name, e)
                            }
                          >
                            {isFav ? "★" : "☆"}
                          </button>

                          <button
                            type="button"
                            className="mbh-hud-btn mbh-hud-btn-sm mbh-hud-btn-primary"
                            disabled={busyName !== null}
                            title="(x:0, y:0) 위치에 생성"
                            onClick={() => void executeSpawn(entry)}
                          >
                            + 추가
                          </button>
                        </div>
                      </div>

                      {entry.effect && (
                        <div
                          style={{
                            marginTop: "4px",
                            color: "#cbd5e1",
                            fontSize: "11.5px",
                            whiteSpace: "pre-line"
                          }}
                        >
                          {entry.effect}
                        </div>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </div>

      {/* 드래그 시 오직 반투명 이미지만 마우스 위치에 스냅 (backdrop-filter/overflow 클리핑·오프셋 회피를 위해 document.body 포탈 사용) */}
      {dragState?.active &&
        dragState.entry.imageUrl &&
        typeof document !== "undefined" &&
        createPortal(
          <img
            className="mbh-hud-drag-img"
            src={dragState.entry.imageUrl}
            alt=""
            draggable={false}
            style={{
              left: `${dragState.x}px`,
              top: `${dragState.y}px`,
              width: `${Math.max(24, Math.round(48 * dragState.scale))}px`,
              height: `${Math.max(24, Math.round(48 * dragState.scale))}px`
            }}
          />,
          document.body
        )}
    </div>
  )
}
