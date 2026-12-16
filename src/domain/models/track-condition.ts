import { AlignmentValueKind } from './railway';

/** The curve and gradient to show for the current track position, already filtered and rounded. */
export type TrackConditionState = {
  /** Minimum radius of the current curve, rounded to 10 m; null when nothing should be shown. */
  curveRadiusMeters: number | null;
  curveSectionId: string | null;
  /**
   * Gradient in ‰, rounded to 1‰. Signed for the direction of travel (positive = climbing)
   * when gradientDirectionKnown, otherwise the absolute value.
   */
  gradientPermille: number | null;
  gradientDirectionKnown: boolean;
  gradientSectionId: string | null;
  curveValueKind: AlignmentValueKind | null;
  gradientValueKind: AlignmentValueKind | null;
  /** Route/position confidence used for the decision (diagnostics only). */
  confidence: number;
};

export const EMPTY_TRACK_CONDITION: TrackConditionState = {
  curveRadiusMeters: null,
  curveSectionId: null,
  gradientPermille: null,
  gradientDirectionKnown: false,
  gradientSectionId: null,
  curveValueKind: null,
  gradientValueKind: null,
  confidence: 0,
};
