import type { HudAreaState } from './types';

export function formatAreaText(area: HudAreaState | undefined): string {
  if (!area || area.prefectureName === null) return '';
  return area.isCrossing ? `→${area.prefectureName}` : area.prefectureName;
}
