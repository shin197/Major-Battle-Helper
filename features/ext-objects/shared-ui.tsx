import React from "react"

import {
  formatTagBracket,
  formatTagFilterClause,
  normalizeTagFilterExpression,
  normalizeTagName,
  parseTagInputList
} from "~utils/tag-utils"
import type {
  BoardStructInstance,
  BoardStructSchema,
  BoardStructStoreData,
  BoardToken,
  BoardTokenType,
  ContainerLayoutConfig,
  ResolvedBoardStruct,
  StructFieldDef,
  TagFilterExpression,
  TagFilterLiteral
} from "~utils/types"

export const TOKEN_TYPE_LABELS: Record<BoardTokenType, string> = {
  roomCharacter: "캐릭터",
  roomItem: "스크린 패널",
  roomMarker: "마커 패널",
  roomDeck: "덱",
  roomDice: "주사위"
}

export const TOKEN_TYPE_COLORS: Record<BoardTokenType, string> = {
  roomCharacter: "#38bdf8",
  roomItem: "#a78bfa",
  roomMarker: "#f59e0b",
  roomDeck: "#34d399",
  roomDice: "#f472b6"
}

export const ALL_TOKEN_TYPES: BoardTokenType[] = [
  "roomCharacter",
  "roomItem",
  "roomMarker",
  "roomDeck",
  "roomDice"
]

export function tokenDisplayName(t: BoardToken): string {
  if (t.label) return t.label
  return `${TOKEN_TYPE_LABELS[t.type] || t.type} (${t.id.slice(0, 6)})`
}

export function shortTokenOptionLabel(t: BoardToken): string {
  const raw = tokenDisplayName(t)
  const clipped = raw.length > 34 ? `${raw.slice(0, 34)}...` : raw
  return `[${TOKEN_TYPE_LABELS[t.type]}] ${clipped} (${Math.round(t.x)}, ${Math.round(t.y)})`
}

export function hasAnyLayoutConfig(cfg?: ContainerLayoutConfig): boolean {
  if (!cfg) return false
  return Object.values(cfg).some((v) => v !== undefined)
}

export function cleanLayoutConfig(cfg: ContainerLayoutConfig): ContainerLayoutConfig | undefined {
  const out: ContainerLayoutConfig = {}
  if (typeof cfg.maxItems === "number" && Number.isFinite(cfg.maxItems) && cfg.maxItems > 0) {
    out.maxItems = Math.floor(cfg.maxItems)
  }
  const setNonNeg = (
    key: "offsetTop" | "offsetLeft" | "offsetRight" | "offsetBottom" | "gapX" | "gapY"
  ) => {
    const v = cfg[key]
    if (typeof v === "number" && Number.isFinite(v) && v >= 0) {
      out[key] = v
    }
  }
  setNonNeg("offsetTop")
  setNonNeg("offsetLeft")
  setNonNeg("offsetRight")
  setNonNeg("offsetBottom")
  setNonNeg("gapX")
  setNonNeg("gapY")
  if (cfg.flow === "row" || cfg.flow === "col") out.flow = cfg.flow
  if (cfg.overflowPolicy === "reject" || cfg.overflowPolicy === "adjacent") {
    out.overflowPolicy = cfg.overflowPolicy
  }
  return Object.keys(out).length > 0 ? out : undefined
}

export function formatContainerLayoutSummary(cfg?: ContainerLayoutConfig): string {
  if (!cfg || !hasAnyLayoutConfig(cfg)) return "기본값 (무제한 · 여백 0 · 가로)"
  const parts: string[] = []
  if (cfg.maxItems && cfg.maxItems > 0) parts.push(`최대 ${cfg.maxItems}`)
  const margins = [
    cfg.offsetTop ? `상${cfg.offsetTop}` : "",
    cfg.offsetLeft ? `좌${cfg.offsetLeft}` : "",
    cfg.offsetRight ? `우${cfg.offsetRight}` : "",
    cfg.offsetBottom ? `하${cfg.offsetBottom}` : ""
  ].filter(Boolean)
  if (margins.length > 0) parts.push(`여백 ${margins.join("/")}`)
  if (cfg.gapX || cfg.gapY) parts.push(`간격 ${cfg.gapX ?? 0}×${cfg.gapY ?? 0}`)
  if (cfg.flow === "col") parts.push("세로 우선")
  if (cfg.overflowPolicy === "adjacent") parts.push("바깥 인접배치")
  return parts.length > 0 ? parts.join(" · ") : "기본값 (무제한 · 여백 0 · 가로)"
}

export interface ContainerLayoutEditorProps {
  value?: ContainerLayoutConfig
  fallback?: ContainerLayoutConfig
  disabled?: boolean
  onChange: (next: ContainerLayoutConfig | undefined) => void
  onReset?: () => void
}

export function ContainerLayoutEditor({
  value,
  fallback,
  disabled,
  onChange,
  onReset
}: ContainerLayoutEditorProps) {
  const cur = value || {}
  const updateNum = (
    key: "maxItems" | "offsetTop" | "offsetLeft" | "offsetRight" | "offsetBottom" | "gapX" | "gapY",
    raw: string
  ) => {
    const trimmed = raw.trim()
    const next: ContainerLayoutConfig = { ...cur }
    if (trimmed === "") {
      delete next[key]
    } else {
      const parsed = Number(trimmed)
      if (!Number.isFinite(parsed) || parsed < 0) return
      next[key] = key === "maxItems" ? Math.floor(parsed) : parsed
    }
    onChange(cleanLayoutConfig(next))
  }

  const updateStr = (key: "flow" | "overflowPolicy", val: string) => {
    const next: ContainerLayoutConfig = { ...cur }
    if (!val) {
      delete next[key]
    } else if (key === "flow") {
      next.flow = val as "row" | "col"
    } else {
      next.overflowPolicy = val as "reject" | "adjacent"
    }
    onChange(cleanLayoutConfig(next))
  }

  const labelStyle: React.CSSProperties = {
    display: "block",
    fontSize: "10.5px",
    color: "#94a3b8",
    marginBottom: "3px"
  }
  const inputStyle: React.CSSProperties = {
    width: "100%",
    fontSize: "12px",
    padding: "4px 6px"
  }

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        gap: "8px",
        padding: "8px 10px",
        borderRadius: "6px",
        background: "rgba(15,23,42,.55)",
        border: "1px solid rgba(96,165,250,.25)"
      }}
    >
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1.2fr", gap: "8px" }}>
        <div>
          <label style={labelStyle}>최대 수용 개수 (0=무제한)</label>
          <input
            type="number"
            min={0}
            step={1}
            className="mb-st-input"
            style={inputStyle}
            disabled={disabled}
            value={cur.maxItems ?? ""}
            placeholder={fallback?.maxItems ? `기본 ${fallback.maxItems}` : "무제한"}
            onChange={(e) => updateNum("maxItems", e.target.value)}
          />
        </div>
        <div>
          <label style={labelStyle}>채움 진행 방향 (0° 기준)</label>
          <select
            className="mb-st-select"
            style={inputStyle}
            disabled={disabled}
            value={cur.flow ?? ""}
            onChange={(e) => updateStr("flow", e.target.value)}
          >
            <option value="">
              {fallback?.flow
                ? `스키마 기본 (${fallback.flow === "col" ? "세로" : "가로"})`
                : "가로 우선 (행 → 열)"}
            </option>
            <option value="row">가로 우선 (행 → 열)</option>
            <option value="col">세로 우선 (열 → 행)</option>
          </select>
        </div>
        <div>
          <label style={labelStyle}>공간/개수 초과 정책</label>
          <select
            className="mb-st-select"
            style={inputStyle}
            disabled={disabled}
            value={cur.overflowPolicy ?? ""}
            onChange={(e) => updateStr("overflowPolicy", e.target.value)}
          >
            <option value="">
              {fallback?.overflowPolicy
                ? `스키마 기본 (${fallback.overflowPolicy === "adjacent" ? "바깥 인접" : "거부"})`
                : "거부 (배치 안 함 / 제자리 복귀)"}
            </option>
            <option value="reject">거부 (배치 안 함 / 제자리 복귀)</option>
            <option value="adjacent">트레이 바깥 인접 배치</option>
          </select>
        </div>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(6, 1fr)", gap: "6px" }}>
        <div>
          <label style={labelStyle}>상단 여백</label>
          <input
            type="number"
            min={0}
            step={0.5}
            className="mb-st-input"
            style={inputStyle}
            disabled={disabled}
            value={cur.offsetTop ?? ""}
            placeholder={String(fallback?.offsetTop ?? 0)}
            onChange={(e) => updateNum("offsetTop", e.target.value)}
          />
        </div>
        <div>
          <label style={labelStyle}>좌측 여백</label>
          <input
            type="number"
            min={0}
            step={0.5}
            className="mb-st-input"
            style={inputStyle}
            disabled={disabled}
            value={cur.offsetLeft ?? ""}
            placeholder={String(fallback?.offsetLeft ?? 0)}
            onChange={(e) => updateNum("offsetLeft", e.target.value)}
          />
        </div>
        <div>
          <label style={labelStyle}>우측 여백</label>
          <input
            type="number"
            min={0}
            step={0.5}
            className="mb-st-input"
            style={inputStyle}
            disabled={disabled}
            value={cur.offsetRight ?? ""}
            placeholder={String(fallback?.offsetRight ?? 0)}
            onChange={(e) => updateNum("offsetRight", e.target.value)}
          />
        </div>
        <div>
          <label style={labelStyle}>하단 여백</label>
          <input
            type="number"
            min={0}
            step={0.5}
            className="mb-st-input"
            style={inputStyle}
            disabled={disabled}
            value={cur.offsetBottom ?? ""}
            placeholder={String(fallback?.offsetBottom ?? 0)}
            onChange={(e) => updateNum("offsetBottom", e.target.value)}
          />
        </div>
        <div>
          <label style={labelStyle}>가로 간격</label>
          <input
            type="number"
            min={0}
            step={0.5}
            className="mb-st-input"
            style={inputStyle}
            disabled={disabled}
            value={cur.gapX ?? ""}
            placeholder={String(fallback?.gapX ?? 0)}
            onChange={(e) => updateNum("gapX", e.target.value)}
          />
        </div>
        <div>
          <label style={labelStyle}>세로 간격</label>
          <input
            type="number"
            min={0}
            step={0.5}
            className="mb-st-input"
            style={inputStyle}
            disabled={disabled}
            value={cur.gapY ?? ""}
            placeholder={String(fallback?.gapY ?? 0)}
            onChange={(e) => updateNum("gapY", e.target.value)}
          />
        </div>
      </div>

      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" }}>
        <span style={{ fontSize: "10.5px", color: "#64748b" }}>
          단위: 그리드 칸 (소수점 가능)
        </span>
        {onReset && hasAnyLayoutConfig(value) && !disabled && (
          <button
            type="button"
            className="mb-st-btn"
            style={{ padding: "2px 7px", fontSize: "10.5px" }}
            onClick={onReset}
          >
            초기화
          </button>
        )}
      </div>
    </div>
  )
}

export interface StructTagsCardProps {
  struct: BoardStructInstance
  isSaving: boolean
  onAddTags: (rawInput: string) => Promise<void>
  onRemoveTag: (tag: string) => Promise<void>
}

export function StructTagsCard({
  struct,
  isSaving,
  onAddTags,
  onRemoveTag
}: StructTagsCardProps) {
  const [tagInput, setTagInput] = React.useState("")

  const submit = async () => {
    const trimmed = tagInput.trim()
    if (!trimmed) return
    await onAddTags(trimmed)
    setTagInput("")
  }

  return (
    <div className="mb-st-card" style={{ padding: "10px 12px" }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" }}>
        <span style={{ fontSize: "12.5px", fontWeight: 700, color: "#93c5fd" }}>
          {"\u{1F3F7}\u{FE0F}"} 태그
        </span>
      </div>

      <div style={{ display: "flex", flexWrap: "wrap", gap: "5px", alignItems: "center" }}>
        {(struct.tags || []).length === 0 ? (
          <span style={{ fontSize: "11.5px", color: "#64748b" }}>부여된 태그 없음</span>
        ) : (
          (struct.tags || []).map((rawTg) => {
            const tg = normalizeTagName(rawTg) || rawTg
            return (
              <span
                key={tg}
                className="mb-st-badge"
                style={{
                  background: "rgba(56,189,248,.18)",
                  border: "1px solid rgba(56,189,248,.45)",
                  color: "#bae6fd",
                  gap: "5px"
                }}
                title={formatTagBracket(tg)}
              >
                <span>{tg}</span>
                <button
                  type="button"
                  onClick={() => void onRemoveTag(tg)}
                  title={`오브젝트와 소속 토큰에서 '${tg}' 제거`}
                  style={{
                    background: "none",
                    border: "none",
                    color: "#fca5a5",
                    cursor: "pointer",
                    padding: "0 2px",
                    fontSize: "12px",
                    lineHeight: 1
                  }}
                >
                  ×
                </button>
              </span>
            )
          })
        )}
      </div>

      <div style={{ display: "flex", gap: "6px", alignItems: "center" }}>
        <input
          className="mb-st-input"
          style={{ flex: 1, fontSize: "12px", padding: "5px 8px" }}
          value={tagInput}
          onChange={(e) => setTagInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && tagInput.trim()) {
              e.preventDefault()
              void submit()
            }
          }}
          placeholder="#태그 입력 후 Enter (예: #지형, #아군)"
        />
        <button
          type="button"
          className="mb-st-btn mb-st-btn-primary"
          style={{ padding: "5px 10px", fontSize: "12px" }}
          disabled={isSaving || !tagInput.trim()}
          onClick={() => void submit()}
        >
          + 태그 추가
        </button>
      </div>
    </div>
  )
}

export interface DeleteObjectFooterCardProps {
  objectLabel: string
  tokenCount?: number
  isSaving: boolean
  onUnlinkOnly: () => Promise<void>
  onDeleteWithTokens?: () => Promise<void>
}

export function DeleteObjectFooterCard({
  objectLabel,
  isSaving,
  onUnlinkOnly
}: DeleteObjectFooterCardProps) {
  return (
    <div
      style={{
        display: "flex",
        justifyContent: "flex-end",
        marginTop: "2px"
      }}
    >
      <button
        type="button"
        className="mb-st-btn"
        style={{ borderColor: "rgba(251,191,36,.4)", color: "#fde68a" }}
        disabled={isSaving}
        onClick={() => void onUnlinkOnly()}
      >
        {"\u{1F513}"} {objectLabel} 연결 해제
      </button>
    </div>
  )
}

export function collectAvailableTagsPool(
  registeredTags?: readonly string[],
  structs?: readonly Pick<BoardStructInstance, "tags">[],
  tokens?: readonly Pick<BoardToken, "tags">[]
): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  const push = (raw: string) => {
    const norm = normalizeTagName(raw)
    if (norm && !seen.has(norm)) {
      seen.add(norm)
      out.push(norm)
    }
  }
  for (const t of registeredTags || []) push(t)
  for (const st of structs || []) {
    for (const t of st.tags || []) push(t)
  }
  for (const tk of tokens || []) {
    for (const t of tk.tags || []) push(t)
  }
  return out
}

export interface TagFilterBuilderProps {
  value?: TagFilterExpression
  availableTags: string[]
  disabled?: boolean
  label?: string
  onChange: (next: TagFilterExpression | undefined) => void
}

export function TagFilterBuilder({
  value,
  availableTags,
  disabled,
  label = "태그 필터",
  onChange
}: TagFilterBuilderProps) {
  const normalized = React.useMemo(() => normalizeTagFilterExpression(value), [value])
  const clauses = normalized.clauses

  const [draftLiterals, setDraftLiterals] = React.useState<TagFilterLiteral[]>([])
  const [customTagInput, setCustomTagInput] = React.useState("")
  const [localExtraTags, setLocalExtraTags] = React.useState<string[]>([])

  const allPoolTags = React.useMemo(() => {
    const set = new Set<string>()
    for (const t of availableTags) {
      const n = normalizeTagName(t)
      if (n) set.add(n)
    }
    for (const t of localExtraTags) {
      const n = normalizeTagName(t)
      if (n) set.add(n)
    }
    for (const cl of clauses) {
      for (const lit of cl.literals) {
        if (lit.tag) set.add(lit.tag)
      }
    }
    return Array.from(set)
  }, [availableTags, localExtraTags, clauses])

  const toggleDraftTag = (tag: string) => {
    if (disabled) return
    const norm = normalizeTagName(tag)
    if (!norm) return
    setDraftLiterals((prev) => {
      const exists = prev.some((x) => x.tag === norm)
      if (exists) return prev.filter((x) => x.tag !== norm)
      return [...prev, { tag: norm, negated: false }]
    })
  }

  const toggleDraftNegated = (tag: string, negated: boolean) => {
    if (disabled) return
    setDraftLiterals((prev) =>
      prev.map((x) => (x.tag === tag ? { ...x, negated } : x))
    )
  }

  const handleAddCustomTagsToDraft = () => {
    const parsed = parseTagInputList(customTagInput)
    if (parsed.length === 0) return
    setLocalExtraTags((prev) => Array.from(new Set([...prev, ...parsed])))
    setDraftLiterals((prev) => {
      const next = [...prev]
      for (const t of parsed) {
        if (!next.some((x) => x.tag === t)) {
          next.push({ tag: t, negated: false })
        }
      }
      return next
    })
    setCustomTagInput("")
  }

  const handleCommitClause = () => {
    if (disabled || draftLiterals.length === 0) return
    const nextExpr = normalizeTagFilterExpression({
      clauses: [...clauses, { literals: draftLiterals }]
    })
    onChange(nextExpr.clauses.length > 0 ? nextExpr : undefined)
    setDraftLiterals([])
  }

  const handleRemoveClause = (idx: number) => {
    if (disabled) return
    const nextClauses = clauses.filter((_, i) => i !== idx)
    onChange(nextClauses.length > 0 ? { clauses: nextClauses } : undefined)
  }

  const handleClearAll = () => {
    if (disabled) return
    setDraftLiterals([])
    onChange(undefined)
  }

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        gap: "7px",
        padding: "8px 10px",
        borderRadius: "7px",
        background: "rgba(15,23,42,.5)",
        border: "1px solid rgba(148,163,184,.18)",
        minWidth: 0
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "8px",
          flexWrap: "wrap"
        }}
      >
        <span style={{ fontSize: "11.5px", fontWeight: 700, color: "#cbd5e1" }}>
          {"\u{1F3F7}\u{FE0F}"} {label}
        </span>
        {clauses.length > 0 && !disabled && (
          <button
            type="button"
            className="mb-st-btn"
            style={{ padding: "2px 7px", fontSize: "10.5px" }}
            onClick={handleClearAll}
          >
            조건 초기화
          </button>
        )}
      </div>

      {/* 활성 OR 괄호 조건 목록 */}
      {clauses.length === 0 ? (
        <div style={{ fontSize: "11px", color: "#64748b" }}>
          적용된 태그 조건 없음 (모든 태그 허용)
        </div>
      ) : (
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "5px" }}>
          {clauses.map((cl, idx) => (
            <React.Fragment key={idx}>
              {idx > 0 && (
                <span
                  style={{
                    fontSize: "10.5px",
                    fontWeight: 800,
                    color: "#fbbf24",
                    padding: "0 2px"
                  }}
                >
                  OR
                </span>
              )}
              <span
                className="mb-st-badge"
                style={{
                  padding: "3px 8px",
                  gap: "6px",
                  background: "rgba(59,130,246,.16)",
                  border: "1px solid rgba(96,165,250,.42)",
                  color: "#e2e8f0",
                  fontSize: "11.5px"
                }}
              >
                <span>{formatTagFilterClause(cl)}</span>
                {!disabled && (
                  <button
                    type="button"
                    onClick={() => handleRemoveClause(idx)}
                    style={{
                      background: "none",
                      border: "none",
                      color: "#fca5a5",
                      cursor: "pointer",
                      padding: 0,
                      fontSize: "12px",
                      lineHeight: 1
                    }}
                    title="이 괄호 조건 제거"
                  >
                    ×
                  </button>
                )}
              </span>
            </React.Fragment>
          ))}
        </div>
      )}

      {/* 새 괄호(AND 묶음) 빌더 */}
      {!disabled && (
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: "6px",
            paddingTop: "6px",
            borderTop: "1px solid rgba(255,255,255,.06)",
            minWidth: 0
          }}
        >
          {/* 등록된/존재하는 태그 선택 풀 + 직접 입력 */}
          <div style={{ display: "flex", flexWrap: "wrap", gap: "4px", alignItems: "center" }}>
            {allPoolTags.map((tg) => {
              const selected = draftLiterals.some((x) => x.tag === tg)
              return (
                <button
                  key={tg}
                  type="button"
                  onClick={() => toggleDraftTag(tg)}
                  style={{
                    padding: "2px 8px",
                    borderRadius: "999px",
                    fontSize: "11px",
                    cursor: "pointer",
                    background: selected ? "rgba(56,189,248,.24)" : "rgba(255,255,255,.05)",
                    border: selected
                      ? "1px solid rgba(56,189,248,.65)"
                      : "1px solid rgba(255,255,255,.1)",
                    color: selected ? "#bae6fd" : "#94a3b8"
                  }}
                >
                  {tg}
                </button>
              )
            })}
            <div style={{ display: "inline-flex", gap: "4px", alignItems: "center", minWidth: 0 }}>
              <input
                className="mb-st-input"
                style={{ width: "115px", fontSize: "11px", padding: "2px 6px" }}
                value={customTagInput}
                onChange={(e) => setCustomTagInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault()
                    handleAddCustomTagsToDraft()
                  }
                }}
                placeholder="#태그 직접입력"
              />
              {customTagInput.trim() && (
                <button
                  type="button"
                  className="mb-st-btn"
                  style={{ padding: "2px 7px", fontSize: "10.5px" }}
                  onClick={handleAddCustomTagsToDraft}
                >
                  선택
                </button>
              )}
            </div>
          </div>

          {/* 선택된 태그들의 NOT 설정 및 AND 괄호 추가 버튼 */}
          {draftLiterals.length > 0 && (
            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                alignItems: "center",
                justifyContent: "space-between",
                gap: "6px",
                padding: "6px 8px",
                borderRadius: "6px",
                background: "rgba(30,41,59,.7)",
                border: "1px dashed rgba(96,165,250,.35)"
              }}
            >
              <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "5px" }}>
                {draftLiterals.map((lit, i) => (
                  <React.Fragment key={lit.tag}>
                    {i > 0 && (
                      <span style={{ fontSize: "10px", fontWeight: 700, color: "#93c5fd" }}>
                        AND
                      </span>
                    )}
                    <span
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: "5px",
                        padding: "2px 7px",
                        borderRadius: "6px",
                        background: lit.negated
                          ? "rgba(239,68,68,.18)"
                          : "rgba(56,189,248,.15)",
                        border: lit.negated
                          ? "1px solid rgba(248,113,113,.45)"
                          : "1px solid rgba(56,189,248,.35)",
                        fontSize: "11.5px",
                        color: lit.negated ? "#fecaca" : "#e0f2fe"
                      }}
                    >
                      <label
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: "3px",
                          cursor: "pointer",
                          fontSize: "10.5px",
                          color: lit.negated ? "#fca5a5" : "#94a3b8"
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={!!lit.negated}
                          onChange={(e) => toggleDraftNegated(lit.tag, e.target.checked)}
                        />
                        <span>NOT</span>
                      </label>
                      <span style={{ fontWeight: 700 }}>
                        {lit.negated ? `!${lit.tag}` : lit.tag}
                      </span>
                      <button
                        type="button"
                        onClick={() => toggleDraftTag(lit.tag)}
                        style={{
                          background: "none",
                          border: "none",
                          color: "#94a3b8",
                          cursor: "pointer",
                          padding: 0,
                          fontSize: "11px"
                        }}
                      >
                        ×
                      </button>
                    </span>
                  </React.Fragment>
                ))}
              </div>

              <button
                type="button"
                className="mb-st-btn mb-st-btn-primary"
                style={{ padding: "4px 9px", fontSize: "11px" }}
                onClick={handleCommitClause}
              >
                + 조건 괄호 추가
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

export interface SpecializedObjectEditorProps {
  struct: BoardStructInstance
  schema: BoardStructSchema | null
  resolved: ResolvedBoardStruct | undefined
  storeData: BoardStructStoreData
  allTokens: BoardToken[]
  allTokensWithHidden: BoardToken[]
  tokenOwnerMap: Map<
    string,
    { struct: BoardStructInstance; schema: BoardStructSchema | null; field: StructFieldDef }
  >
  isSaving: boolean
  arrangingKey: string | null
  onUpdateDraft: (
    updater: (s: BoardStructInstance) => BoardStructInstance,
    reResolve?: boolean
  ) => void
  onTransferAndBindTokens: (
    fieldKey: string,
    tokens: BoardToken[],
    mode: "append" | "replace"
  ) => void
  onRequestBoardPick: (label: string, onPick: (picked: BoardToken) => void) => void
  onArrangeContainer: (field: StructFieldDef, itemIndex: number) => Promise<void>
  onBulkManipulate: (
    targets: BoardToken[],
    action: "select" | "show" | "hide" | "lock" | "unlock" | "freeze" | "unfreeze" | "delete",
    closeModalOnSelect?: boolean
  ) => Promise<void>
  onSaveAsTemplate: () => Promise<void>
  onAddStructTags: (rawInput: string) => Promise<void>
  onRemoveStructTag: (tag: string) => Promise<void>
  onDeleteObject: (mode: "unlink_only" | "delete_tokens") => Promise<void>
}
