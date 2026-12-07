import type {
  BoardTokenType,
  CcfoliaParam,
  TagFilterClause,
  TagFilterExpression,
  TagFilterLiteral,
  TagQueryOptions
} from "./types"

/**
 * 현재 태그 부착을 지원하는 보드 토큰 타입
 * - roomItem (스크린 패널): memo 필드에 [#태그] 형식으로 저장
 * - roomMarker (마커 패널): text 필드에 [#태그] 형식으로 저장
 * - roomCharacter (캐릭터): params 배열 내 "@tags" 파라미터에 [#태그] 형식으로 저장
 * - roomDeck, roomDice: 태그 불가
 */
export const TAGGABLE_TOKEN_TYPES: BoardTokenType[] = [
  "roomItem",
  "roomMarker",
  "roomCharacter"
]

/**
 * 캐릭터 토큰 내부용 태그 파라미터 이름
 */
export const CHARACTER_TAG_PARAM_KEY = "@tags"

export function isTaggableTokenType(type?: BoardTokenType | string | null): boolean {
  return type === "roomItem" || type === "roomMarker" || type === "roomCharacter"
}

export function isTaggableSelectType(selectType?: string | null): boolean {
  return selectType === "item" || selectType === "marker" || selectType === "character"
}

/**
 * 사용자 입력 문자열("버프", "#버프", "[#버프]")을 표준 태그명("#버프")으로 정규화합니다.
 */
export function normalizeTagName(raw: string): string {
  if (!raw) return ""
  let cleaned = raw.trim()
  // 양끝 대괄호 제거
  if (cleaned.startsWith("[") && cleaned.endsWith("]")) {
    cleaned = cleaned.slice(1, -1).trim()
  }
  // 내부에 남은 대괄호 및 공백 정리
  cleaned = cleaned.replace(/[\[\]]/g, "").trim()
  // 앞쪽 # 제거 후 단일 # 부여
  cleaned = cleaned.replace(/^#+/, "").trim()
  if (!cleaned) return ""
  return `#${cleaned}`
}

/**
 * 여러 개의 태그가 섞인 입력값(예: "#버프, #화상", "[#버프] [#화상]", "버프 화상")을
 * 정규화된 고유 태그 배열(["#버프", "#화상"])로 파싱합니다.
 */
export function parseTagInputList(rawInput: string): string[] {
  if (!rawInput || !rawInput.trim()) return []
  const result: string[] = []
  const seen = new Set<string>()

  const pushTag = (candidate: string) => {
    const norm = normalizeTagName(candidate)
    if (norm && !seen.has(norm)) {
      seen.add(norm)
      result.push(norm)
    }
  }

  // 1) [#...] 형태가 명시적으로 들어있는 경우 우선 추출
  let remaining = rawInput
  const bracketRegex = /\[(#?[^\[\]]+)\]/g
  let match: RegExpExecArray | null
  while ((match = bracketRegex.exec(rawInput)) !== null) {
    pushTag(match[1])
  }
  remaining = remaining.replace(bracketRegex, " ")

  // 2) 나머지 텍스트를 쉼표(,) 또는 공백 기준으로 분리하여 추출
  const parts = remaining.split(/[,\s]+/)
  for (const part of parts) {
    if (part.trim()) {
      pushTag(part)
    }
  }

  return result
}

/**
 * 표준 태그명("#버프")을 설명란 삽입용 토큰("[#버프]")으로 포맷팅합니다.
 */
export function formatTagBracket(tag: string): string {
  const norm = normalizeTagName(tag)
  return norm ? `[${norm}]` : ""
}

/**
 * 토큰 설명란(memo 또는 text)에서 [#태그] 패턴을 모두 추출하여
 * 정규화된 고유 태그 배열(["#버프", ...])로 반환합니다.
 */
export function extractTagsFromText(text?: string | null): string[] {
  if (!text || typeof text !== "string") return []
  const result: string[] = []
  const seen = new Set<string>()
  const regex = /\[(#[^\[\]]+)\]/g
  let match: RegExpExecArray | null
  while ((match = regex.exec(text)) !== null) {
    const norm = normalizeTagName(match[1])
    if (norm && !seen.has(norm)) {
      seen.add(norm)
      result.push(norm)
    }
  }
  return result
}

/**
 * 텍스트에서 [#태그] 구문을 제거한 순수 설명/이름 문자열을 반환합니다.
 */
export function stripTagsFromText(text?: string | null): string {
  if (!text || typeof text !== "string") return ""
  return text
    .replace(/[ \t]*\[#[^\[\]]+\]/g, "")
    .replace(/\[#[^\[\]]+\][ \t]*/g, "")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .join(" ")
    .trim()
}

/**
 * 기존 텍스트(memo 또는 text)에 새로운 태그들을 중복 없이 추가한 새 텍스트를 반환합니다.
 */
export function addTagsToText(
  text: string | undefined | null,
  tagsToAdd: string[]
): string {
  const baseText = typeof text === "string" ? text : ""
  const existingTags = extractTagsFromText(baseText)
  const existing = new Set(existingTags)

  const bracketsToAdd: string[] = []
  for (const rawTag of tagsToAdd) {
    const norm = normalizeTagName(rawTag)
    if (norm && !existing.has(norm)) {
      existing.add(norm)
      bracketsToAdd.push(`[${norm}]`)
    }
  }

  if (bracketsToAdd.length === 0) return baseText

  const appended = bracketsToAdd.join(" ")
  const trimmedEnd = baseText.trimEnd()
  if (!trimmedEnd) {
    return appended
  }

  // 기존 태그가 하나도 없던 텍스트라면 줄바꿈(\n)으로 다음 줄에 태그 영역을 구분해 배치하고,
  // 이미 태그가 존재한다면 기존 태그 뒤에 공백(" ")을 두고 이어 붙입니다.
  if (existingTags.length === 0) {
    return `${trimmedEnd}\n${appended}`
  }

  return `${trimmedEnd} ${appended}`
}

/**
 * 기존 텍스트(memo 또는 text)에서 지정한 태그들을 제거한 새 텍스트를 반환합니다.
 */
export function removeTagsFromText(
  text: string | undefined | null,
  tagsToRemove: string[]
): string {
  const baseText = typeof text === "string" ? text : ""
  if (!baseText) return ""

  const removeSet = new Set(
    tagsToRemove.map(normalizeTagName).filter((t) => t.length > 0)
  )
  if (removeSet.size === 0) return baseText

  const lines: string[] = []
  for (const line of baseText.split("\n")) {
    let removedInLine = false
    const nextLine = line.replace(/\[(#[^\[\]]+)\]/g, (fullMatch, inner) => {
      const norm = normalizeTagName(inner)
      if (removeSet.has(norm)) {
        removedInLine = true
        return ""
      }
      return fullMatch
    })
    const normalized = nextLine.replace(/[ \t]{2,}/g, " ").trimEnd()
    if (removedInLine) {
      const trimmed = normalized.trimStart()
      // 태그만 있던 줄이 빈 줄로 바뀐 경우 빈 줄을 남기지 않고 제거
      if (!trimmed) continue
      lines.push(trimmed)
    } else {
      lines.push(normalized)
    }
  }

  // 줄바꿈 구조는 유지하되, 앞뒤 빈 줄과 공백 정리
  return lines
    .join("\n")
    .replace(/^\n+|\n+$/g, "")
    .trim()
}

/**
 * 기존 텍스트 내 특정 태그 이름을 새 태그 이름으로 변경합니다.
 */
export function renameTagInText(
  text: string | undefined | null,
  oldTag: string,
  newTag: string
): string {
  const baseText = typeof text === "string" ? text : ""
  if (!baseText) return ""

  const normOld = normalizeTagName(oldTag)
  const normNew = normalizeTagName(newTag)
  if (!normOld || !normNew || normOld === normNew) return baseText

  const hadNewAlready = extractTagsFromText(baseText).includes(normNew)
  if (hadNewAlready) {
    // 이미 새 태그를 가지고 있다면 기존 태그만 제거하여 중복 방지
    return removeTagsFromText(baseText, [normOld])
  }

  let replacedOnce = false
  return baseText
    .replace(/\[(#[^\[\]]+)\]/g, (fullMatch, inner) => {
      const norm = normalizeTagName(inner)
      if (norm === normOld) {
        if (!replacedOnce) {
          replacedOnce = true
          return `[${normNew}]`
        }
        return ""
      }
      return fullMatch
    })
    .split("\n")
    .map((line) => line.replace(/[ \t]{2,}/g, " ").trimEnd())
    .join("\n")
    .trim()
}

export function getCharacterTagsParamText(
  params?: Array<{ label?: string; value?: string }> | null
): string {
  if (!Array.isArray(params)) return ""
  const found = params.find((p) => String(p?.label || "").trim() === CHARACTER_TAG_PARAM_KEY)
  return typeof found?.value === "string" ? found.value : ""
}

export function buildCharacterTagParamsPatch(
  existingParams: CcfoliaParam[] | undefined | null,
  newTagText: string
): CcfoliaParam[] {
  const base = Array.isArray(existingParams)
    ? existingParams.map((p) => ({ label: String(p?.label || ""), value: String(p?.value ?? "") }))
    : []
  const cleaned = newTagText.trim()
  const idx = base.findIndex((p) => p.label.trim() === CHARACTER_TAG_PARAM_KEY)

  if (!cleaned) {
    if (idx >= 0) base.splice(idx, 1)
    return base
  }

  if (idx >= 0) {
    base[idx] = { label: CHARACTER_TAG_PARAM_KEY, value: cleaned }
  } else {
    base.push({ label: CHARACTER_TAG_PARAM_KEY, value: cleaned })
  }
  return base
}

export function matchesTagQuery(
  tags: readonly string[] | undefined | null,
  query: TagQueryOptions
): boolean {
  const normalizedTags = new Set(
    (tags || []).map((t) => normalizeTagName(t)).filter(Boolean)
  )

  const excludeList = (query.exclude || []).map(normalizeTagName).filter(Boolean)
  for (const ex of excludeList) {
    if (normalizedTags.has(ex)) return false
  }

  const includeList = (query.include || []).map(normalizeTagName).filter(Boolean)
  if (includeList.length === 0) {
    return true
  }

  const mode = query.mode === "any" ? "any" : "all"
  if (mode === "any") {
    return includeList.some((inc) => normalizedTags.has(inc))
  }
  return includeList.every((inc) => normalizedTags.has(inc))
}

/**
 * 정형화된 태그 필터 식(DNF: 바깥 OR, 안쪽 AND, 리터럴 NOT)을 정규화합니다.
 */
export function normalizeTagFilterExpression(
  expr?: TagFilterExpression | null
): TagFilterExpression {
  if (!expr || !Array.isArray(expr.clauses)) {
    return { clauses: [] }
  }
  const clauses: TagFilterClause[] = []
  for (const rawClause of expr.clauses) {
    if (!rawClause || !Array.isArray(rawClause.literals)) continue
    const seen = new Map<string, boolean>()
    const literals: TagFilterLiteral[] = []
    for (const rawLit of rawClause.literals) {
      if (!rawLit) continue
      const normTag = normalizeTagName(String(rawLit.tag || ""))
      if (!normTag) continue
      const negated = rawLit.negated === true
      const key = `${negated ? "!" : ""}${normTag}`
      if (seen.has(key)) continue
      seen.set(key, true)
      literals.push(negated ? { tag: normTag, negated: true } : { tag: normTag })
    }
    if (literals.length > 0) {
      clauses.push({ literals })
    }
  }
  return { clauses }
}

export function hasActiveTagFilter(expr?: TagFilterExpression | null): boolean {
  if (!expr || !Array.isArray(expr.clauses)) return false
  return expr.clauses.some(
    (c) =>
      Array.isArray(c?.literals) &&
      c.literals.some((l) => !!normalizeTagName(String(l?.tag || "")))
  )
}

/**
 * 정형화된 DNF 태그 필터 식 평가기:
 * - 조건이 비어있으면 항상 true
 * - 바깥 clauses 중 하나라도(OR) 내부 모든 literals를 만족하면(AND, negated는 NOT) true
 */
export function evaluateTagFilterExpression(
  tags: readonly string[] | undefined | null,
  expr?: TagFilterExpression | null
): boolean {
  const normalizedExpr = normalizeTagFilterExpression(expr)
  if (normalizedExpr.clauses.length === 0) return true

  const tagSet = new Set(
    (tags || []).map((t) => normalizeTagName(t)).filter(Boolean)
  )

  return normalizedExpr.clauses.some((clause) =>
    clause.literals.every((lit) =>
      lit.negated ? !tagSet.has(lit.tag) : tagSet.has(lit.tag)
    )
  )
}

export function formatTagFilterClause(clause: TagFilterClause): string {
  const parts = (clause.literals || [])
    .map((lit) => {
      const norm = normalizeTagName(String(lit.tag || ""))
      if (!norm) return ""
      return lit.negated ? `!${norm}` : norm
    })
    .filter(Boolean)
  if (parts.length === 0) return ""
  return parts.length === 1 ? `(${parts[0]})` : `(${parts.join(" AND ")})`
}

export function formatTagFilterExpression(expr?: TagFilterExpression | null): string {
  const norm = normalizeTagFilterExpression(expr)
  if (norm.clauses.length === 0) return ""
  return norm.clauses.map(formatTagFilterClause).filter(Boolean).join(" OR ")
}

/**
 * 토큰 객체에서 태그가 저장되는 원본 텍스트 필드 값을 가져옵니다.
 * - roomItem (스크린 패널): memo
 * - roomMarker (마커 패널): text
 * - roomCharacter (캐릭터): params["@tags"]
 */
export function getTokenTagSourceText(token: {
  type?: BoardTokenType | string
  _type?: string
  memo?: string
  text?: string
  params?: Array<{ label?: string; value?: string }>
}): string {
  // 주의: 코코포리아 원본 roomItem 객체에는 type: "object" 필드가 존재하므로
  // 확장 프로그램의 정규화 타입인 _type("roomItem" | "roomMarker" | "roomCharacter")을 우선 사용해야 합니다.
  const tType = token._type || token.type
  if (tType === "roomItem") return typeof token.memo === "string" ? token.memo : ""
  if (tType === "roomMarker") return typeof token.text === "string" ? token.text : ""
  if (tType === "roomCharacter") return getCharacterTagsParamText(token.params)
  return ""
}

/**
 * 토큰 타입에 맞춰 업데이트할 Firestore 패치 데이터를 생성합니다.
 * - roomItem: { memo }
 * - roomMarker: { text }
 * - roomCharacter: { params } (기존 파라미터 보존 + "@tags" 갱신)
 */
export function buildTokenTagPatchData(
  tokenType: BoardTokenType | string,
  newSourceText: string,
  existingParams?: CcfoliaParam[] | null
): Record<string, any> | null {
  if (tokenType === "roomItem") return { memo: newSourceText }
  if (tokenType === "roomMarker") return { text: newSourceText }
  if (tokenType === "roomCharacter") {
    return { params: buildCharacterTagParamsPatch(existingParams, newSourceText) }
  }
  return null
}
