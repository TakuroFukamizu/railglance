/**
 * Display policy for the curve radius / gradient HUD text
 * (docs/CURVE_RADIUS_AND_GRADIENT_DESIGN.md 7.1, 7.2).
 *
 * The thresholds are product settings that keep the HUD quiet; they are not legal limits
 * and never imply a safe or permitted speed. Tune them after on-device evaluation.
 */
export type TrackConditionConfig = {
  conventionalCurveMaxRadiusMeters: number;
  highSpeedCurveMaxRadiusMeters: number;
  gradientMinAbsPermille: number;
  enterConfidence: number;
  keepConfidence: number;
  minimumDisplayMs: number;
  /**
   * A shown section stays shown this far past either end, so GPS jitter at a section
   * boundary does not make the HUD blink. A new section never starts inside the margin.
   */
  sectionExitMarginMeters: number;
  /** Lines that use the high-speed (Shinkansen) radius threshold. */
  highSpeedLineIds: readonly string[];
  lineOverrides: Readonly<Record<string, { curveMaxRadiusMeters?: number; gradientMinAbsPermille?: number }>>;
};

export const DEFAULT_TRACK_CONDITION_CONFIG: TrackConditionConfig = {
  conventionalCurveMaxRadiusMeters: 600,
  highSpeedCurveMaxRadiusMeters: 2500,
  gradientMinAbsPermille: 20,
  enterConfidence: 0.8,
  keepConfidence: 0.6,
  minimumDisplayMs: 3000,
  sectionExitMarginMeters: 20,
  // Phase A pilots (Odakyu Odawara, JR Tokaido) are both conventional lines.
  highSpeedLineIds: [],
  lineOverrides: {},
};
