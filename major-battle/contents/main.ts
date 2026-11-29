import { waitForCoreEngine } from "~major-battle/main/dicebot"
import {
  loadMainFeatures,
  type FeatureDefinition
} from "~utils/feature-manager"

const majorBattleMainFeatures: FeatureDefinition[] = [
  {
    id: "major-battle",
    name: "Major Battle 기능",
    init: waitForCoreEngine
  }
]

loadMainFeatures(majorBattleMainFeatures)
