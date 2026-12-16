# 急曲線半径・急勾配表示 Phase A Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 現在の線路上位置に対応する静的な曲線・勾配区間を選び、`R400m  登25‰` 形式で HUD（raw text、Canvas プレビュー、実機）に表示する基盤を作る。

**Architecture:** `TrackSegment` に任意の `curveSections` / `gradientSections` を足す。新しいドメインサービス `TrackConditionEstimator` が、毎回の描画 tick で現在セグメントと線路上位置から区間を選び、信頼度・閾値・ヒステリシスを適用して `TrackConditionState` を返す。`HudRenderer` がそれを `trackGeometryText` に整形する。実データの区間は投入しない（正解資料が未定）。テストは合成データで行う。

**Tech Stack:** TypeScript, Vitest (`pnpm test`), ESLint (`pnpm lint`), Even Hub SDK, `evenhub-simulator`

**Spec:** `docs/CURVE_RADIUS_AND_GRADIENT_DESIGN.md`（特に 5, 5.1, 7.0〜7.2, 8, 12 節）

## Global Constraints

- 配信スキーマは `RAILWAY_DATASET_SCHEMA_VERSION = '1.1.0'` のまま据え置く。区間配列は任意項目。
- 区間配列の検証失敗は、タイルを拒否せず、そのセグメントの区間配列だけを捨てる。
- 曲線・勾配から速度（安全速度・制限速度）を一切算出しない。表示閾値に実測速度を使わない。
- Phase A は `valueKind` が `'authoritative'` または `'curated'` の区間だけを表示する。`'map-derived'` と `'dem-derived'` は表示しない。
- 現在区間のみを表示し、予告表示はしない。
- 閾値（7.1 節）: 普通鉄道 `R <= 600`、新幹線等 `R <= 2500`、勾配 `|‰| >= 20`、`enterConfidence 0.80`、`keepConfidence 0.60`、`minimumDisplayMs 3000`。（実装後のレビューで 0.75 / 0.55 と位置誤差モデルに改めた。現行の規則は設計書 7.2 節）
- 丸め: 半径は 10 m 単位、勾配は 1‰ 単位。
- 表示文言: `R400m`、`登25‰`、`降25‰`、方向未確定は `25‰`。半径と勾配の両方がある場合は半角スペース2つで連結して `R400m  登25‰`。値がないときは空文字（`--` や `R--` は出さない）。
- 進行方向: `UP` は `from -> to`、`DOWN` はその逆。`DOWN` では `gradientPermilleForward` の符号を反転する。
- `tracking-config.ts` と路線判定の挙動には触れない。
- 小田原線・東海道線の実データ区間は入れない。R2 デプロイやデータセット公開は行わない。

## Review Focus

1. **方向の既定値の洗浄**: `JourneyStateEstimator` は方向不明時に `'UP'` を既定し、それが `navState.direction` を経由して次 tick で「確定方向」になる（`journey-state-estimator.ts` の navState 分岐）。方位から得た方向だけを確定とみなす。→ Task 2 のテスト `does not treat the defaulted UP as confirmed on the next tick`
2. **セグメント境界**: 区間の `endOffsetMeters` ちょうどの位置や、次セグメントへ移った直後に古い値を持ち越さない。→ Task 3 のテスト `clears immediately when the segment changes` と `treats endOffsetMeters as exclusive`
3. **LOST での即時消去**: 最低表示時間 3 秒中でも LOST なら即座に消す。→ Task 3 のテスト `clears immediately on lost even within the minimum display time`
4. **不正な区間データ**: `NaN`、範囲外、重複区間を含むタイルでも路線判定は動き続ける。→ Task 1 のテスト `drops invalid sections without rejecting the tile`
5. **trackPositionMeters が null**: 推測航法開始直後などで位置が null のとき例外を出さず空にする。→ Task 3 のテスト `returns empty state when trackPositionMeters is null`

---

### Task 1: 区間モデルと検証

**Files:**
- Modify: `src/domain/models/railway.ts`（`TrackSegment` に任意項目を追加し、区間型を定義）
- Create: `src/domain/railway/track-alignment.ts`
- Modify: `src/infrastructure/storage/railway-dataset-schema.ts`（`parseH3TileData` のセグメントループ）
- Test: `tests/railway/track-alignment.test.ts`, `tests/storage/railway-dataset-schema.test.ts`（既存なら追記、なければ作成）

**Interfaces:**
- Produces (in `railway.ts`):
  ```ts
  export type AlignmentValueKind = 'authoritative' | 'curated' | 'map-derived' | 'dem-derived';
  export type CurveSection = { id: string; startOffsetMeters: number; endOffsetMeters: number; minRadiusMeters: number; turnDirection?: 'LEFT' | 'RIGHT' | 'MIXED'; valueKind: AlignmentValueKind; confidence: number; provenance?: DataProvenance[] };
  export type GradientSection = { id: string; startOffsetMeters: number; endOffsetMeters: number; gradientPermilleForward: number; valueKind: AlignmentValueKind; confidence: number; provenance?: DataProvenance[] };
  // TrackSegment に追加: curveSections?: CurveSection[]; gradientSections?: GradientSection[];
  ```
  `provenance` は設計書では必須だが、合成データのテストを簡潔にするため型では任意とし、実データ投入時の品質ゲートで必須にする。
- Produces (in `track-alignment.ts`):
  - `validateCurveSections(sections: unknown, segmentLengthMeters: number): CurveSection[] | null`
  - `validateGradientSections(sections: unknown, segmentLengthMeters: number): GradientSection[] | null`
  - `findSectionAt<T extends { startOffsetMeters: number; endOffsetMeters: number }>(sections: readonly T[] | undefined, localOffsetMeters: number): T | null`
  - `MAX_ABS_GRADIENT_PERMILLE = 80`（普通鉄道の想定範囲を大きく超える値を止める品質ゲート）

  検証関数は、規則（5.1 節）をすべて満たせば開始距離順にソートした配列を返し、1件でも違反があれば `null` を返す。規則: 配列であること、各値が有限、`0 <= start < end <= segmentLengthMeters`、`minRadiusMeters > 0`、`|gradientPermilleForward| <= MAX_ABS_GRADIENT_PERMILLE`、`0 <= confidence <= 1`、`valueKind` が4種のいずれか、`id` が空でない文字列、ソート後に隣接区間が重複しない（`prev.end <= next.start`）。
  `findSectionAt` は `start <= offset < end` で探す（終端は含まない）。

- [ ] **Step 1: 失敗するテストを書く**

`tests/railway/track-alignment.test.ts`:
- `accepts valid sections and sorts them by start offset`: 開始 500 と 0 の2区間を渡すと、開始 0, 500 の順で返る。
- `rejects non-finite, out-of-range, and overlapping sections`: `NaN` の start、`end > 1000`（長さ 1000）、`start >= end`、`minRadiusMeters: 0`、`confidence: 1.2`、`gradientPermilleForward: 120`、`[0,600)` と `[500,900)` の重複、それぞれ `null`。
- `findSectionAt treats endOffsetMeters as exclusive`: 区間 `[100, 300)` に対し、99 → null、100 → 区間、299.9 → 区間、300 → null。

`tests/storage/railway-dataset-schema.test.ts`:
- `drops invalid sections without rejecting the tile`: 2セグメントのタイルで、片方に `curveSections: [{... startOffsetMeters: NaN ...}]`、もう片方に正しい `gradientSections`。`parseH3TileData` は例外を出さず、前者の `curveSections` は `undefined`、後者の `gradientSections` は残る。
- `keeps tiles without section arrays unchanged`: 区間配列のないタイルはそのまま通る。

- [ ] **Step 2: 失敗を確認**

Run: `pnpm vitest run tests/railway/track-alignment.test.ts tests/storage/railway-dataset-schema.test.ts`
Expected: FAIL（モジュールまたはエクスポートが存在しない）

- [ ] **Step 3: 実装**

`railway.ts` に型を追加し、`track-alignment.ts` に3関数と定数を実装する。`parseH3TileData` のセグメントループ末尾で、`curveSections` / `gradientSections` が存在するとき、セグメント長（`lengthMeters`、なければ座標の haversine 合計）を基準に検証し、`null` なら当該プロパティを `delete` する。`RAILWAY_DATASET_SCHEMA_VERSION` は変更しない。

- [ ] **Step 4: 合格を確認**

Run: `pnpm vitest run tests/railway/track-alignment.test.ts tests/storage/railway-dataset-schema.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/domain/models/railway.ts src/domain/railway/track-alignment.ts src/infrastructure/storage/railway-dataset-schema.ts tests/railway/track-alignment.test.ts tests/storage/railway-dataset-schema.test.ts
git commit -m "Add optional curve and gradient sections to track segments"
```

### Task 2: 確定方向の区別

**Files:**
- Modify: `src/domain/models/railway.ts`（`JourneyState`）
- Modify: `src/domain/railway/journey-state-estimator.ts`（方向決定部 約 206〜237 行、`reset` / `invalidateRoute`）
- Test: `tests/railway/journey-state-estimator.test.ts`

**Interfaces:**
- Produces: `JourneyState.directionConfirmed?: boolean`。現在の `direction` が、この路線ロック中に GPS 方位から一度でも決まった方向と一致するとき `true`。既定値 `'UP'` と、それを `navState` 経由で引き継いだだけの方向は `false`。
- 実装方針: `private headingDirection: TravelDirection = 'UNKNOWN'` を追加し、方位分岐（`direction = diff < 90 ? 'UP' : 'DOWN'`）でだけ更新する。`reset()` と `invalidateRoute()` で `'UNKNOWN'` に戻す。`directionConfirmed = this.headingDirection !== 'UNKNOWN' && this.headingDirection === direction`。既存の方向決定ロジック自体は変えない。

- [ ] **Step 1: 失敗するテストを書く**

- `marks direction confirmed when derived from heading`: 方位付きサンプルで `update` → `directionConfirmed === true`。
- `does not treat the defaulted UP as confirmed on the next tick`: 方位なし・直前サンプルなしで `update` → `direction === 'UP'` かつ `directionConfirmed === false`。続けて `navState.direction = 'UP'` を渡して方位なしで再度 `update` → `directionConfirmed === false` のまま。
- `clears confirmation on invalidateRoute`: 方位で確定後に `invalidateRoute()` → 次の方位なし `update` で `false`。

- [ ] **Step 2: 失敗を確認**

Run: `pnpm vitest run tests/railway/journey-state-estimator.test.ts`
Expected: FAIL（`directionConfirmed` が `undefined`）

- [ ] **Step 3: 実装**（上記方針どおり。`directionConfirmed` を返す全 `return` に含める。路線未確定で早期 return する箇所は `false`）

- [ ] **Step 4: 合格を確認**

Run: `pnpm vitest run tests/railway`
Expected: PASS（既存テストを含む）

- [ ] **Step 5: Commit**

```bash
git add src/domain/models/railway.ts src/domain/railway/journey-state-estimator.ts tests/railway/journey-state-estimator.test.ts
git commit -m "Report whether the journey direction came from a GPS heading"
```

### Task 3: TrackConditionEstimator と表示設定

**Files:**
- Create: `src/config/track-condition-config.ts`
- Create: `src/domain/models/track-condition.ts`
- Create: `src/domain/railway/track-condition-estimator.ts`
- Test: `tests/railway/track-condition-estimator.test.ts`

**Interfaces:**
- Consumes: Task 1 の `findSectionAt`、区間型。Task 2 の `JourneyState.directionConfirmed`。
- Produces (`track-condition-config.ts`):
  ```ts
  export type TrackConditionConfig = {
    conventionalCurveMaxRadiusMeters: number; // 600
    highSpeedCurveMaxRadiusMeters: number;    // 2500
    gradientMinAbsPermille: number;           // 20
    enterConfidence: number;                  // 0.80
    keepConfidence: number;                   // 0.60
    minimumDisplayMs: number;                 // 3000
    highSpeedLineIds: readonly string[];      // [] (Phase A のパイロットは普通鉄道のみ)
    lineOverrides: Readonly<Record<string, { curveMaxRadiusMeters?: number; gradientMinAbsPermille?: number }>>; // {}
  };
  export const DEFAULT_TRACK_CONDITION_CONFIG: TrackConditionConfig;
  ```
- Produces (`track-condition.ts`):
  ```ts
  export type TrackConditionState = {
    curveRadiusMeters: number | null;       // 10 m 単位に丸め済み
    curveSectionId: string | null;
    gradientPermille: number | null;        // 進行方向基準、1‰ 単位。方向未確定なら絶対値
    gradientDirectionKnown: boolean;
    gradientSectionId: string | null;
    curveValueKind: AlignmentValueKind | null;
    gradientValueKind: AlignmentValueKind | null;
    confidence: number;                     // 判定に使った min 信頼度（診断用）
  };
  export const EMPTY_TRACK_CONDITION: TrackConditionState;
  ```
- Produces (`track-condition-estimator.ts`):
  ```ts
  export type TrackConditionInput = {
    segment: TrackSegment | null;
    navState: TrackNavigationState;
    journey: JourneyState;
    nowMs: number;
  };
  export class TrackConditionEstimator {
    constructor(config?: TrackConditionConfig);
    update(input: TrackConditionInput): TrackConditionState;
    reset(): void;
  }
  ```

判定規則（曲線と勾配それぞれ独立に適用する）:
1. 空にする条件: `segment` が null、`navState.trackPositionMeters` が null、`navState.mode === 'lost'`、`journey.line` が null、`journey.status` が `'TRACKING'` 以外。いずれも内部の表示中状態を破棄する（最低表示時間を待たない）。
2. `localOffset = trackPositionMeters - (segment.startOffsetMeters ?? 0)` で `findSectionAt`。
3. `valueKind` が `'authoritative'` / `'curated'` 以外の区間は無視する。
4. 閾値: 曲線は `minRadiusMeters <= 路線の半径閾値`（`lineOverrides[lineId]` → `highSpeedLineIds` に含まれれば新幹線値 → 普通鉄道値の順）。勾配は `|gradientPermilleForward| >= 勾配閾値`。
5. （設計書 7.2 節の位置誤差モデルに置き換え済み。`navState.confidence` は判定に使わない）信頼度 `c = min(journey.confidence, navState.confidence, section.confidence)`。表示中でない区間は `c >= enterConfidence` で表示開始。表示中の同一区間（`segment.id` と区間 `id` が一致）は `c >= keepConfidence` で維持。
6. 最低表示時間: 表示中の同一区間に位置が留まっている間は、表示開始から `minimumDisplayMs` 未満なら `c` が `keepConfidence` を下回っても表示を続ける。区間を出た、セグメントが変わった、規則1に該当した場合は直ちに消す。
7. 勾配の符号: `journey.directionConfirmed === true` かつ `journey.direction` が `UP`/`DIRECTION_A` なら正のまま、`DOWN`/`DIRECTION_B` なら反転。それ以外は絶対値を出し `gradientDirectionKnown = false`。
8. 丸め: 半径 `Math.round(r / 10) * 10`、勾配 `Math.round(g)`。

- [ ] **Step 1: 失敗するテストを書く**

合成セグメント `seg-a`（`startOffsetMeters: 1000`, `lengthMeters: 2000`）に曲線 `[200, 800)` R=403 curated conf 0.95、勾配 `[500, 1500)` +24.6‰ curated conf 0.95。
- `shows radius and uphill gradient when travelling UP`: 位置 1600（local 600）、UP、confirmed → `curveRadiusMeters 400`、`gradientPermille 25`、`gradientDirectionKnown true`。
- `flips the gradient sign when travelling DOWN`: 同位置、DOWN、confirmed → `gradientPermille -25`。
- `shows the absolute gradient when the direction is not confirmed`: UP、`directionConfirmed: false` → `gradientPermille 25`、`gradientDirectionKnown false`。
- `hides sections below the threshold`: R=650 → `curveRadiusMeters null`。勾配 15‰ → null。
- `uses the high-speed radius threshold for listed lines`: R=2000、`highSpeedLineIds` に路線 ID → 表示。未登録 → 非表示。
- `ignores map-derived and dem-derived sections`
- `requires enterConfidence to start and keepConfidence to stay`: conf 0.75 で開始しない。0.85 で開始後、`minimumDisplayMs` 経過後に 0.65 → 維持、0.55 → 消える。
- `keeps showing within the minimum display time even below keepConfidence`: 開始 1 秒後に 0.5 → 表示継続。
- `clears immediately on lost even within the minimum display time`
- `clears immediately when the segment changes`: 区間のない `seg-b` に移る → null。
- `treats endOffsetMeters as exclusive`: local 800 → 曲線 null。
- `returns empty state when trackPositionMeters is null`

- [ ] **Step 2: 失敗を確認**

Run: `pnpm vitest run tests/railway/track-condition-estimator.test.ts`
Expected: FAIL（モジュールが存在しない）

- [ ] **Step 3: 実装**（上記規則どおり。曲線用と勾配用に同じ「表示中区間の保持」ロジックを使うので、`{ segmentId, sectionId, sinceMs }` を持つ小さな内部ヘルパーを1つ作り両方に使う）

- [ ] **Step 4: 合格を確認**

Run: `pnpm vitest run tests/railway/track-condition-estimator.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/config/track-condition-config.ts src/domain/models/track-condition.ts src/domain/railway/track-condition-estimator.ts tests/railway/track-condition-estimator.test.ts
git commit -m "Add the track condition estimator for curve and gradient display"
```

### Task 4: HUD 表示文字列（raw text と Canvas）

**Files:**
- Modify: `src/domain/models/hud.ts`（`segmentMaxSpeedText` を `trackGeometryText: string` に置き換え）
- Modify: `src/infrastructure/even-g2/hud-renderer.ts`
- Modify: `src/infrastructure/even-g2/canvas-hud-renderer.ts:131`
- Modify: `tests/telemetry/telemetry.test.ts`（`segmentMaxSpeedText` の参照を置き換え）
- Test: `tests/even-g2/hud-renderer.test.ts`

**Interfaces:**
- Consumes: Task 3 の `TrackConditionState`。
- Produces:
  - `export function formatTrackGeometryText(state: TrackConditionState | null): string`（`hud-renderer.ts` から export）
  - `HudRenderer.createViewModel(speedState, journeyState, currentTimeMs, trackCondition?: TrackConditionState | null): HudViewModel`（第4引数は任意。既存呼び出しは変更不要）
  - `HudSegmentState.trackGeometryText: string`

規則: `formatTrackGeometryText` は Global Constraints の文言どおり。`createViewModel` は `statusMode` が `'LOST'`、`'UNCERTAIN'`、`'REACQUIRING'` のとき `trackGeometryText` を空にする（設計書 7.2 節。`REACQUIRING` は位置が補正中のため保守的に空にする）。`DR`、`SPEED_UNKNOWN`、`GPS_DEGRADED` では推定器の結果をそのまま使う。raw text の最終行は、`trackGeometryText` が空でなければ `${trackGeometryText}  ${distText}        ${statusRightText}`、空なら現行どおり。Canvas は `segment.trackGeometryText` を描き、空なら何も描かない（`区間標準` のフォールバックを削除）。

- [ ] **Step 1: 失敗するテストを書く**

- `formats radius and direction-aware gradient`: `{R 400, +25, known}` → `'R400m  登25‰'`、`-25` → `'R400m  降25‰'`、`{R null, 25, unknown}` → `'25‰'`、`{R 400, null}` → `'R400m'`、`EMPTY_TRACK_CONDITION` → `''`、`null` → `''`。
- `puts the geometry text into the view model and raw text`: GPS 状態で `trackGeometryText === 'R400m  登25‰'`、`rawFormattedText` の最終行がそれで始まる。
- `blanks the geometry text while uncertain, reacquiring, or lost`
- `keeps the geometry text during dead reckoning and speed unknown`
- `defaults to an empty geometry text when no track condition is given`

- [ ] **Step 2: 失敗を確認**

Run: `pnpm vitest run tests/even-g2/hud-renderer.test.ts`
Expected: FAIL

- [ ] **Step 3: 実装**

- [ ] **Step 4: 合格を確認**

Run: `pnpm vitest run tests/even-g2 tests/telemetry && pnpm exec tsc --noEmit`
Expected: PASS、型エラーなし

- [ ] **Step 5: Commit**

```bash
git add src/domain/models/hud.ts src/infrastructure/even-g2/hud-renderer.ts src/infrastructure/even-g2/canvas-hud-renderer.ts tests/even-g2/hud-renderer.test.ts tests/telemetry/telemetry.test.ts
git commit -m "Show the track geometry text in the HUD view model and preview"
```

### Task 5: AppController への組み込みと診断ログ

**Files:**
- Modify: `src/app/app-controller.ts`（`onRenderTick` 約 553〜600 行、リセット・路線無効化を行う箇所）
- Modify: `src/infrastructure/logging/logger.ts`（`EstimationLogEntry`）
- Test: `tests/app/` 配下の AppController テスト（既存のファイルに追記。該当がなければ `tests/app/app-controller-track-condition.test.ts` を作成）

**Interfaces:**
- Consumes: Task 3 の `TrackConditionEstimator`、Task 4 の `createViewModel` 第4引数。
- Produces: `EstimationLogEntry.trackCondition?: TrackConditionState`

実装: `AppController` に `private trackConditionEstimator = new TrackConditionEstimator()` を持つ。`onRenderTick` で `journeyEstimator.update` の後、`createViewModel` の前に `update({ segment: currentSeg, navState: this.currentFullSpeedState.navState, journey: this.currentJourney, nowMs: now })` を呼び、結果を `createViewModel` とログに渡す。`journeyEstimator.reset()` / `invalidateRoute()` を呼んでいる箇所すべてで `trackConditionEstimator.reset()` も呼ぶ。

- [ ] **Step 1: 失敗するテストを書く**

- `passes the current track condition to the HUD`: 曲線区間（R400 curated conf 0.95）付きセグメントを返すリポジトリと、その区間内にロックされる状態で render tick を回し、`evenG2Adapter.render` に渡された view model の `segment.trackGeometryText` が `'R400m'` を含む。既存の AppController テストのハーネス（フェイクのリポジトリ・アダプター）を流用する。

- [ ] **Step 2: 失敗を確認**

Run: `pnpm vitest run tests/app`
Expected: FAIL

- [ ] **Step 3: 実装**

- [ ] **Step 4: 合格を確認**

Run: `pnpm test && pnpm lint && pnpm exec tsc --noEmit`
Expected: すべて PASS

- [ ] **Step 5: Commit**

```bash
git add src/app/app-controller.ts src/infrastructure/logging/logger.ts tests/app
git commit -m "Feed the track condition into the HUD on every render tick"
```

### Task 6: 実機 SEGMENT コンテナの複数行化

**Files:**
- Modify: `src/infrastructure/even-g2/even-g2-adapter.ts`（`pushTextContainers` 約 530〜547 行、コンテナ定義 約 723〜735 行）
- Test: `tests/even-g2/even-g2-adapter.test.ts`

**Interfaces:**
- Consumes: Task 4 の `HudSegmentState.trackGeometryText`。

実装: SEGMENT コンテナを `yPosition: 172`、`height: 72` に変更する（速度画像は `y=70`〜`170`、Footer は `y=248`）。`segmentContent` は、`trackGeometryText` が空でなければ `${1行目}\n${trackGeometryText}`、空なら1行目だけ。Footer は変更しない。

- [ ] **Step 1: 失敗するテストを書く**

- `sends the geometry text as a second line of the segment container`: `trackGeometryText: 'R400m  登25‰'` の view model を render → `containerName: 'segment'` の `textContainerUpgrade` の `content` が `'\nR400m  登25‰'` で終わる。
- `sends a single-line segment when there is no geometry text`: `content` に `\n` を含まない。
- `lays out the segment container between the speed image and the footer`: 起動時のコンテナ定義で segment が `y=172`、`height=72`、`172 + 72 <= 248`。

- [ ] **Step 2: 失敗を確認**

Run: `pnpm vitest run tests/even-g2/even-g2-adapter.test.ts`
Expected: FAIL

- [ ] **Step 3: 実装**

- [ ] **Step 4: 合格を確認**

Run: `pnpm test && pnpm lint && pnpm exec tsc --noEmit`
Expected: PASS

- [ ] **Step 5: シミュレーターで確認**

`pnpm dev` で起動し、デバッグ用に合成区間付きの状態で `\n` が改行として描かれること、`‰`・`登`・`降` が表示されること、2行目が Footer と重ならないことを確認する。改行が描かれない、またはグリフが欠ける場合は、ここで止めて結果を報告する（フォールバック: 補助情報行用の別テキストコンテナ、`25/1000` 表記）。実機での確認は利用者に依頼する。

- [ ] **Step 6: Commit**

```bash
git add src/infrastructure/even-g2/even-g2-adapter.ts tests/even-g2/even-g2-adapter.test.ts
git commit -m "Give the G2 segment container a second line for track geometry"
```

## 対象外（後続）

- 小田原線・東海道線の実データ区間の投入と、そのための ETL（原本のキロ程から路線・セグメントへの投影、セグメント分割）。正解資料が決まってから別計画にする。
- `RailwayLine.railwayClass` の追加。Phase A は `highSpeedLineIds` 設定で代替する。
- `docs/HUD_UI_UX_REQUIREMENTS.md` の `区間MAX 115` 記述の更新は、実機確認後に行う。
