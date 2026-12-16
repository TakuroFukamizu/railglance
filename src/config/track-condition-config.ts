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
  /** Route and section confidence to start / keep a section (not the navigation confidence). */
  enterConfidence: number;
  keepConfidence: number;
  minimumDisplayMs: number;
  /**
   * A shown section stays shown this far past either end, so GPS jitter at a section
   * boundary does not make the HUD blink. A new section never starts inside the margin.
   */
  sectionExitMarginMeters: number;
  /**
   * Position error model (design doc 7.2): error = accuracy of the last fix that placed the
   * train on the route + its age x (positionErrorBaseRateMps + positionErrorSpeedRatio x speed).
   * A section starts when the error is at most enterMaxErrorToSectionRatio of its length and
   * stays while at most keepMaxErrorToSectionRatio, never above maxPositionErrorMeters.
   */
  positionErrorBaseRateMps: number;
  positionErrorSpeedRatio: number;
  enterMaxErrorToSectionRatio: number;
  keepMaxErrorToSectionRatio: number;
  maxPositionErrorMeters: number;
  /** A fix further than max(its accuracy, this) from the polyline is not on the modelled track. */
  offTrackMinMeters: number;
  /** Lines that use the high-speed (Shinkansen) radius threshold. */
  highSpeedLineIds: readonly string[];
  lineOverrides: Readonly<Record<string, { curveMaxRadiusMeters?: number; gradientMinAbsPermille?: number }>>;
};

export const DEFAULT_TRACK_CONDITION_CONFIG: TrackConditionConfig = {
  conventionalCurveMaxRadiusMeters: 600,
  highSpeedCurveMaxRadiusMeters: 2500,
  gradientMinAbsPermille: 20,
  // Measured on the route-edge scenarios: locked route confidence sits at 0.76-0.79 on
  // parallel running, so 0.80 almost never started a section there (2026-12-16 decision).
  enterConfidence: 0.75,
  keepConfidence: 0.55,
  minimumDisplayMs: 3000,
  sectionExitMarginMeters: 20,
  positionErrorBaseRateMps: 0.5,
  positionErrorSpeedRatio: 0.1,
  enterMaxErrorToSectionRatio: 0.25,
  keepMaxErrorToSectionRatio: 0.5,
  maxPositionErrorMeters: 200,
  offTrackMinMeters: 30,
  // Phase A pilots (Odakyu Odawara, JR Tokaido) are both conventional lines.
  highSpeedLineIds: [],
  lineOverrides: {},
};
