export type AreaDemoPoint = { lat: number; lon: number; speedKmh: number; heading: number };

/**
 * Prefecture-border demo: Tokyo (Kamata) -> Kanagawa (Kawasaki) -> outside the
 * bundled range (Sendai). 4 + 14 + 4 fixes, one per second. Kanagawa stays
 * confirmed for more than 10 s, so the "→神奈川県" crossing arrow also expires.
 */
export const AREA_DEMO_POINTS: AreaDemoPoint[] = [
  // Tokyo, around Kamata
  { lat: 35.5626, lon: 139.7161, speedKmh: 40, heading: 200 },
  { lat: 35.5622, lon: 139.7158, speedKmh: 40, heading: 200 },
  { lat: 35.5618, lon: 139.7155, speedKmh: 40, heading: 200 },
  { lat: 35.5614, lon: 139.7152, speedKmh: 40, heading: 200 },
  // Kanagawa, around Kawasaki
  { lat: 35.5313, lon: 139.6969, speedKmh: 40, heading: 200 },
  { lat: 35.5311, lon: 139.6967, speedKmh: 40, heading: 200 },
  { lat: 35.5309, lon: 139.6965, speedKmh: 40, heading: 200 },
  { lat: 35.5307, lon: 139.6963, speedKmh: 40, heading: 200 },
  { lat: 35.5305, lon: 139.6961, speedKmh: 40, heading: 200 },
  { lat: 35.5303, lon: 139.6959, speedKmh: 40, heading: 200 },
  { lat: 35.5301, lon: 139.6957, speedKmh: 40, heading: 200 },
  { lat: 35.5299, lon: 139.6955, speedKmh: 40, heading: 200 },
  { lat: 35.5297, lon: 139.6953, speedKmh: 40, heading: 200 },
  { lat: 35.5295, lon: 139.6951, speedKmh: 40, heading: 200 },
  { lat: 35.5293, lon: 139.6949, speedKmh: 40, heading: 200 },
  { lat: 35.5291, lon: 139.6947, speedKmh: 40, heading: 200 },
  { lat: 35.5289, lon: 139.6945, speedKmh: 40, heading: 200 },
  { lat: 35.5287, lon: 139.6943, speedKmh: 40, heading: 200 },
  // Outside the bundled range, around Sendai
  { lat: 38.2600, lon: 140.8800, speedKmh: 40, heading: 20 },
  { lat: 38.2602, lon: 140.8802, speedKmh: 40, heading: 20 },
  { lat: 38.2604, lon: 140.8804, speedKmh: 40, heading: 20 },
  { lat: 38.2606, lon: 140.8806, speedKmh: 40, heading: 20 },
];
