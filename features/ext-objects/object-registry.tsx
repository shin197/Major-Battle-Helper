import React from "react"

import { EXTENSION_OBJECT_META_MAP } from "~utils/extension-objects"
import type { ExtensionObjectKind } from "~utils/types"

import { ContainerEditorPanel } from "./ContainerEditorPanel"
import { DialEditorPanel } from "./DialEditorPanel"
import { FloatingTextEditorPanel } from "./FloatingTextEditorPanel"
import { GroupEditorPanel } from "./GroupEditorPanel"
import { InfiniteBagEditorPanel } from "./InfiniteBagEditorPanel"
import { OverlayEditorPanel } from "./OverlayEditorPanel"
import { RecorderEditorPanel } from "./RecorderEditorPanel"
import { DeleteObjectFooterCard, type SpecializedObjectEditorProps } from "./shared-ui"
import { SubscriberEditorPanel } from "./SubscriberEditorPanel"

function UpcomingObjectPlaceholderPanel(props: SpecializedObjectEditorProps) {
  const meta =
    EXTENSION_OBJECT_META_MAP[props.struct.kind || "custom"] || EXTENSION_OBJECT_META_MAP.custom
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
      <div className="mb-st-card">
        <div style={{ fontSize: "14px", fontWeight: 700, color: meta.color }}>
          {meta.icon} {props.struct.name} ({meta.label})
        </div>
        <div style={{ fontSize: "12px", color: "#94a3b8", lineHeight: 1.5 }}>
          이 확장 오브젝트 종류(<code>{meta.kind}</code>)의 전용 편집 화면 슬롯은 준비되어 있으며, 후속 단계 구현 시 이곳에 연결됩니다.
        </div>
      </div>
      <DeleteObjectFooterCard
        objectLabel={meta.shortLabel}
        tokenCount={0}
        isSaving={props.isSaving}
        onUnlinkOnly={() => props.onDeleteObject("unlink_only")}
        onDeleteWithTokens={() => props.onDeleteObject("delete_tokens")}
      />
    </div>
  )
}

export const SPECIALIZED_OBJECT_EDITORS: Partial<
  Record<ExtensionObjectKind, React.ComponentType<SpecializedObjectEditorProps>>
> = {
  group: GroupEditorPanel,
  container: ContainerEditorPanel,
  floating_text: FloatingTextEditorPanel,
  overlay: OverlayEditorPanel,
  subscriber: SubscriberEditorPanel,
  recorder: RecorderEditorPanel,
  dial: DialEditorPanel,
  infinite_bag: InfiniteBagEditorPanel,
  deque: UpcomingObjectPlaceholderPanel
}
