# 現在地の都道府県表示 実装計画

> **For agentic workers:** この計画は issue-pipeline の Phase 3 で実行する。
> - 各タスクは `feature-implementer`（Sonnet）がテストファーストで実装する。
> - 実装担当はコミットしない。コミットはメインセッションが行う。
> - ステップは `- [ ]` で追跡する。

**Goal:** 測位の緯度経度から現在の都道府県を端末内で判定し、スマホの「現在の乗車」カードとグラスの常用画面に表示する。県境を越えたら、10 秒間 `→県名` を出す。

**Architecture:**
- **判定**: 純粋な `PolygonAreaLookup`（内外判定）と `PrefectureTracker`（3 回連続で確定するヒステリシスと、県境越え表示の期限）を `src/domain/area/` に置く。
- **AppController**:
  - プロバイダのコールバック経路で、tracker に測位を渡す。
  - 描画のたびに、`HudViewModel.area = { prefectureName, isCrossing }` に写す。
  - 確定したときと期限が切れたときは、県表示だけを差し替えて再描画する。
- **表示**: 各表示面は、時刻を扱わない純粋関数 `formatAreaText(area)` で文字列を作る。
- **境界データ**: N03 から `pnpm build:admin` で生成し、アプリに静的 import で同梱する。

**Tech Stack:** TypeScript、Vite、Vitest（`environment: 'node'`）、ESLint、mapshaper 0.8.23（devDependency、境界データの生成専用）。

**Spec:** `docs/superpowers/specs/2026-12-16-prefecture-display-design.md`。各タスクの実装者は、必ず spec の該当節を読む。spec と食い違う点があれば、spec を正とし、メインセッションに報告する。

**Issue:** #54（受入条件 1〜10）

**仮決定の扱い:** グラスでの表示位置（Issue の自律決定ログ D8）は「要確認」の仮決定として、そのまま実装する。HUD 要件の持ち主の確認で位置が変わった場合に直すのは、Task 4 の `area` コンテナの座標と、footer の幅の定数だけ。

## Global Constraints

- **既定値**（spec の「決定事項と前提」の表のとおり）:
  - 確定の回数: 3
  - 判定に使う精度の上限: 200 m
  - 県境越え表示: 10 000 ms
  - 収録範囲: `[138.0, 34.5, 141.5, 37.75]`（境界ちょうどは内側）
  - 単純化の許容誤差: 20 m
  - グラスの `area` コンテナ: id 5、x=392、y=248、幅 160、高さ 40、`zOrderIndex` 5、`isEventCapture` 0、作成時の `content` は `''`
  - footer コンテナの幅: 392
- **モデル**: `HudViewModel.area?: { prefectureName: string | null; isCrossing: boolean }`。表示面に時刻は渡さない。
- **時計**:
  - 期限の計算は tracker の中だけで行う。
  - AppController は、`AppControllerOptions.areaNow?: () => number`（既定は `() => performance.now()`）から時刻を取る。
  - vitest のフェイクタイマーは、既定では `performance.now()` を進めない。テストでは、`areaNow` にフェイクの時計を注入する。
- **テスト**: Node 環境で、jsdom は無い。DOM は、差し込める最小のインターフェースにして検証する。
- **プライバシー**: 県名と県コードは、`rawFormattedText`、`console.*`、テレメトリ、Sentry に流さない（spec の「プライバシー」）。
- **失敗の隔離**: 県判定の失敗で、既存の路線 HUD を止めない（spec の「失敗の隔離」）。
- **触らないファイル**: `src/etl/`、`src/scripts/build-kanto-dataset.ts`、データセットのスキーマとローダー（`src/infrastructure/storage/`）。
- **言語**: UI の文言は日本語。`innerHTML` は使わない。
- **全体のゲート**: `pnpm test && pnpm lint && pnpm build` がすべて成功すること（lint は `--max-warnings=0`）。全体のゲートを実行するのは、メインセッションだけ。
- **コミットメッセージ**: 英語の命令形で 1 行（既存のログと同じ）。

## Review Focus

壊れやすい入力と、それを守るテストの置き場所。

1. **再検出・ロック・解除による `onLocationUpdate` の再実行**: tracker の回数が増えないこと → Task 3。
2. **時刻と座標が同じ重複した測位**: 数えないこと。時刻が戻った測位は、数えること → Task 1。
3. **`accuracyMeters` が `NaN`、`Infinity`、201**: 無視すること → Task 1。
4. **判定結果が A, B, A, B, … と入れ替わる**: 切り替わらないこと。B, B, C の列では、C が 1 回目になること → Task 1。
5. **県境越え表示の途中で、さらに別の県が確定する**: 期限を更新すること。期限が切れた後に時計が戻っても、`→` が再び出ないこと → Task 1、Task 3。
6. **県境越え表示の期限が、描画の tick の合間に来る**: タイマーで、県表示だけを再描画すること。グラスでは、送る直前の最新のモデルを使うこと → Task 3、Task 4。
7. **`area` の更新が、県名を含む例外で失敗する**: どこにも県名が渡らないこと → Task 4。
8. **lookup が例外を投げる、境界データが壊れている**: 路線 HUD は動き続けること → Task 3、Task 5。
9. **ページの作り直し（再接続）**: 5 コンテナで作り直し、`area` を再送すること → Task 4。
10. **プロバイダの切り替え、`stop` → `start`**: 状態を引き継がないこと → Task 3。

---

## 実行の順序

| 段階 | タスク | 並列 | 依存するタスク |
| --- | --- | --- | --- |
| A | Task 1 判定ドメイン | – | なし |
| B | Task 2 境界データの生成 / Task 3 モデルと AppController | 2 つを並列 | Task 1 |
| C | Task 4 グラス / Task 5 スマホ・プレビュー・出典・デモ・配線・文書 | 2 つを並列 | Task 2、Task 3 |

- 段階 B の前に、メインセッションが mapshaper の追加（`pnpm add -D mapshaper@0.8.23`）を済ませて、コミットしておく。並列で動く Task 3 の依存関係を、途中で変えないため。
- 並列のタスクは、同じ作業ツリーで同時に実装する。タスクの間で、触るファイルは重ならない。
- 並列で動くタスクの実装担当は、自分のテストファイルだけを `pnpm vitest run <ファイル>` で実行して、完了を報告する。`tsc`、`lint`、`pnpm test` の全体は実行しない（相手のタスクの書きかけのファイルで落ちるため）。
- 段階のタスクがすべて終わったら、メインセッションが全体のゲートを通し、タスクごとにコミットする。
- 段階 A は単独のタスクなので、実装担当が全体のゲートまで通してよい。

---

### Task 1: 判定ドメイン（`src/domain/area/`）

**触るファイル:**
- 新規: `src/domain/area/types.ts`、`src/domain/area/admin-boundary-file.ts`、`src/domain/area/polygon-area-lookup.ts`、`src/domain/area/prefecture-tracker.ts`、`src/domain/area/format-area-text.ts`
- 新規テスト: `tests/area/admin-boundary-file.test.ts`、`tests/area/polygon-area-lookup.test.ts`、`tests/area/prefecture-tracker.test.ts`、`tests/area/format-area-text.test.ts`

**内容:**
- `types.ts`: spec の「データ形式」と「判定ロジック」にある型。
  - `AdminBoundaryFile`
  - `AreaLookupResult`
  - `AdministrativeAreaLookup`
  - `HudAreaState`（`{ prefectureName: string | null; isCrossing: boolean }`）
- `parseAdminBoundaryFile(raw: unknown): AdminBoundaryFile`: spec の「型の入口」。
- `PolygonAreaLookup`: spec の「判定ロジック」の `lookup`。検証用の `hitCodes()` も実装する。
- `PrefectureTracker`: spec の `observe` の規則 1〜6（この順番で評価する）と、`snapshot`、`expireCrossing`、`crossingUntilMs`、`reset`。
  - 内部の確定値は、`unconfirmed | outside | prefecture` の 3 値。
  - 既定値は Global Constraints のとおり。オプションで上書きできるようにする。
- `formatAreaText(area: HudAreaState | undefined): string`: 時刻を取らない純粋関数。

**テスト**（合成した正方形の県 A、B、C と、穴のある県を使う。実データは使わない）:
- [ ] parse: 正しい形は通る。次のものは例外になる。
  - `schemaVersion` が 2
  - `bbox` の長さが 3
  - 奇数長のリング
- [ ] lookup: 次の場所を正しく扱う。
  - 内側、外側、穴の中
  - 範囲の外（`outside`）
  - 範囲の境界ちょうど（内側として扱う）
  - 2 県が重なる場所（`unmatched`）
  - 共有辺の上の点（必ず `unmatched`。実装時のレビューで仕様を確定した。spec の「判定ロジック」を参照）
- [ ] lookup: `hitCodes` は、重なる場所で 2 件を返す。
- [ ] tracker: 初回は 3 回で確定し、`isCrossing` は false。
- [ ] tracker: A から B へ 3 回で確定すると、`crossingUntilMs()` は `now + 10000`。
  - `snapshot(now + 9999).isCrossing` は true、`snapshot(now + 10000).isCrossing` は false。
  - その後に `snapshot(now + 5000)`（時計が戻った場合）を呼んでも、false のまま。
- [ ] tracker: A, B, A, B, … では切り替わらない。B, B, C, C, C では C に確定する。B, B, A では回数が 0 に戻る。
- [ ] tracker: 範囲外が 3 回続くと、`prefectureName` が null になる。
  - 範囲外が確定した後に、さらに範囲外が来ても、`changed` は false。
  - 範囲外から県に確定しても（A → 範囲外 → A を含む）、`isCrossing` は false。
- [ ] tracker: 県境越え表示の途中で C が確定すると、期限が更新される。
- [ ] tracker: `expireCrossing()` の後は、`snapshot` に期限前の時刻（時計が戻った場合）を渡しても、`isCrossing` は false。
- [ ] tracker: 精度が `NaN`、`Infinity`、201 の測位は無視する。200 は使う。
- [ ] tracker: `unmatched` は回数を動かさない（B, unmatched, B, B で確定する）。
- [ ] tracker: A が確定した後に、精度の悪い測位だけ、または `unmatched` だけを 10 回流しても、`prefectureName` は A のまま。
- [ ] tracker: 重複の扱い。
  - 直前の測位と、時刻・緯度・経度がすべて同じ測位は、無視する（直前の測位が精度不良で無視されたものでも同じ）。
  - 時刻だけ同じで座標が違う測位、時刻が戻った測位は、数える。
  - `reset()` の後は、同じ測位でも受け付ける。
- [ ] tracker: `observe` の戻り値の `changed` は、確定したときだけ true。
- [ ] format: `undefined`、`prefectureName` が null、通常、`isCrossing` が true、の 4 通り。

**完了条件:** 上のテストが通る。`pnpm test && pnpm lint && pnpm build` が通る（段階 A は単独のため）。

---

### Task 2: 境界データの生成と同梱データ

**触るファイル:**
- 新規:
  - `src/scripts/build-admin-boundaries.ts`
  - `src/scripts/mapshaper.d.ts`（`applyCommands` だけの最小の型宣言）
  - `src/data/admin/prefectures.json`（生成物）
  - `docs/ADMIN_BOUNDARIES.md`
- 新規テスト: `tests/area/prefecture-boundaries.test.ts`
- 変更: `package.json`（`"build:admin"` スクリプトの追加だけ。mapshaper は、メインセッションが段階 B の前に追加済み）

**内容:** spec の「境界データの生成」の節のとおり。
- **入力**: `MLIT_N03_DIR`。都道府県別の zip を展開した `N03-20260101_XX.geojson` を置いたディレクトリ。zip はスクリプトでは扱わない。
- **mapshaper**:
  - API（`applyCommands`）で呼ぶ。コマンド列は、spec にあるものをそのまま使う。
  - 渡す入力は、収録する 13 都県の GeoJSON だけ。隣接 4 県のファイルは、交差の計算と出典の記録にだけ使う。
- **座標の丸め**: 独自の形式に変換するときに、すべての座標を明示的に小数 5 桁に丸める。生成時の検証は、丸めた後の、書き出すものと同じデータで行う。
- **使う部品**: 読み込みと検証には、Task 1 の `parseAdminBoundaryFile`、`PolygonAreaLookup`、`hitCodes` を使う。
- **出力の決定性**: 同じ入力からは、バイト単位で同じ出力にする。
  - 都道府県は、コードの昇順に並べる。
  - `source.files` は、ファイル名の昇順に並べる。
  - JSON は改行なしで書く。
  - `generatedAt` のような時刻は入れない。
- **生成時の検証**（spec のとおり）:
  - 収録する県を、範囲との交差から計算する。その結果が、期待する 13 都県と一致すること。
  - 格子状の検査点で、重なりが 0 であること。
  - 駅の判定が、単純化で悪化しないこと。
  - `MLIT_N02_DIR` がある場合は、線路上のサンプル点の不一致の件数も出力する。
- **生成の実行**: メインセッションが行う。
  - N03: `/tmp/issue-54/n03-geo/`（17 ファイルの GeoJSON を展開済み）。zip は `/tmp/issue-54/n03-src/`。
  - N02: `/tmp/issue-54/n02-src/UTF-8/`。
- **`docs/ADMIN_BOUNDARIES.md`**: 次の内容を書く。
  - ダウンロードの URL（`https://nlftp.mlit.go.jp/ksj/gml/data/N03/N03-2026/N03-20260101_XX_GML.zip`。ダウンロードには、ブラウザに似た User-Agent が必要）
  - 対象の 17 県のコード
  - 展開のコマンド
  - 再生成の手順
  - 出典の表記

**テスト**（`tests/area/prefecture-boundaries.test.ts`。コミット済みの JSON を読む）:
- [ ] `parseAdminBoundaryFile` を通る。`source` が次のとおりである。
  - `dataset === 'N03'`、`edition === '2026-01-01'`、`license === 'CC BY 4.0'`
  - `tool === 'mapshaper 0.8.23'`、`simplifyMeters === 20`
  - `files` が 17 件で、ファイル名の昇順
- [ ] 県コードの集合が `['06','07','08','09','10','11','12','13','14','15','19','20','22']` である。
- [ ] 既知の地点を正しく判定する。座標はテストに直接書く。
  - 13 都県それぞれについて、収録範囲内の地点を 1 つ以上置く。
    - 県庁所在地の駅が範囲内にある 10 都県は、その駅を使う: 茨城=水戸、栃木=宇都宮、群馬=前橋、埼玉=大宮、千葉=千葉、東京=東京、神奈川=横浜、山梨=甲府、長野=長野、静岡=静岡。
    - 福島は郡山駅、新潟は長岡駅を使う（福島駅と新潟駅は範囲外）。
    - 山形は、範囲内の部分が小さく、駅が無い。単純化前の N03 で山形県と判定される範囲内の地点を 1 つ選び、その判定結果を生成ログに残す。
  - 県境付近の駅も判定する: 川崎（神奈川）、蒲田（東京）、川口（埼玉）、赤羽（東京）、市川（千葉）、小岩（東京）、取手（茨城）、我孫子（千葉）、熱海（静岡）、湯河原（神奈川）、大月（山梨）、高尾（東京）、小山（栃木）、古河（茨城）、新町（群馬）、本庄（埼玉）。
  - 駅の座標は、N02 の駅データから取る。
- [ ] 0.05° の格子の全点で、`hitCodes` が 2 件以上を返す点が 0 である。
  - 生成時の検証（0.01° の格子）より粗いのは、CI での実行時間を抑えるため。
  - 細かい検査は生成時に済ませてある。このテストの目的は、コミット済みのデータが手で壊されていないことを確かめること。
- [ ] 範囲の外（例: 仙台 38.26, 140.88）は `outside` になる。

**完了条件:**
- 生成時の検証が通る。
- `MLIT_N02_DIR` を付けて実行したときの不一致の集計が、spec の 20 m 行（63 / 12 / 2 / 0）と一致する。一致しなければ未完了として、差と理由をメインセッションに報告する。
- 生成を 2 回続けて実行すると、出力がバイト単位で一致する。
- 生成ログ（県ごとの点数、ファイルサイズ、不一致の集計、山形の地点の判定）を `/tmp/issue-54/build-admin.log` に保存する。
- 自分のテストファイルが通る。

---

### Task 3: モデルと AppController

**触るファイル:**
- 変更:
  - `src/domain/models/hud.ts`（`area?: HudAreaState` を追加）
  - `src/infrastructure/even-g2/hud-renderer.ts`
  - `src/app/app-controller.ts`
  - `src/infrastructure/even-g2/even-g2-adapter.ts`（変更は 2 つだけ。`EvenG2Adapter` インターフェースと `HybridEvenG2Adapter.render` に、任意の `options?: { logOutput?: boolean }` を足すこと。false のときに、`'[EvenG2 HUD Output]'` の `console.log` を省くこと。Task 4 は段階 C なので、このファイルを並列で触るタスクは無い）
- 新規テスト:
  - `tests/app/app-controller-area.test.ts`
  - `tests/even-g2/hud-renderer-area.test.ts`
  - `tests/even-g2/even-g2-adapter-log-output.test.ts`
  - `tests/telemetry/telemetry-area.test.ts`

**内容:** spec の「AppController への組み込み」のとおり。
- **`HudRenderer.createViewModel(speedState, journeyState, currentTimeMs, area?: HudAreaState)`**: `area` をそのまま `HudViewModel.area` に入れる。`rawFormattedText` には、県名を入れない。
- **`AppControllerOptions`**:
  - `areaLookup?: AdministrativeAreaLookup` を追加する。指定があるときだけ `PrefectureTracker` を作る。無ければ、`area` は常に undefined。
  - `areaNow?: () => number` を追加する。既定は `() => performance.now()`。
- **入力**:
  - プロバイダのコールバックの中で、世代チェックの直後、`onLocationUpdate` の前に、`observe(sample, this.areaNow())` を呼ぶ。
  - 呼び出しは try/catch で囲む。例外が出ても、`onLocationUpdate` は必ず呼ぶ。報告は `captureRuntimeError(error, 'area-observe')` で行い、sample は渡さない。
- **県表示だけの再描画**: 次の 3 つの場合に行う。
  - `changed` のとき
  - 期限のタイマーが発火したとき
  - リセットのとき（`resetEstimationState`、`stop()`）

  手順:
  - `currentViewModel` を、`area` だけを差し替えた新しいオブジェクトにする（`{ ...this.currentViewModel, area: tracker.snapshot(this.areaNow()) }`）。
  - `evenG2Adapter.render(model, { logOutput: false })` を `.catch` 付きで呼ぶ。
  - `runRenderTick()` は呼ばない。
  - `stop()` では、`evenG2Adapter.clear()` より前に行う。
- **期限のタイマー**:
  - 確定した後、`tracker.crossingUntilMs()` が null でなければ、`crossingUntilMs() - this.areaNow()` ms 後に発火するタイマーをかける。
  - 発火したら、`tracker.expireCrossing()` を呼んでから、県表示だけの再描画を行う。
  - タイマーを解除するのは、新しく確定したとき、リセットのとき、`stop()` のとき。
- **`onRenderTick`**: `createViewModel` を呼ぶ行で、`tracker.snapshot(this.areaNow())` を取って渡す。tick の冒頭の `now` は使わない。

**テスト**（フェイクのプロバイダ、フェイクのアダプタ、合成の lookup、注入したフェイクの時計、`vi.useFakeTimers()` を使う。実データは使わない）:
- [ ] 県 A の測位を 3 回流すと、すぐに `render(model, { logOutput: false })` が呼ばれ、`model.area` が `{ prefectureName: A, isCrossing: false }` になる。
- [ ] `startManualReacquire`、`lockSelectedRoute`、`unlockManualRoute` で `onLocationUpdate` が再実行されても、tracker の回数は増えない。県 B の測位 2 回と再検出 1 回では、確定しない。
- [ ] `switchLocationProvider` でリセットされ、`area.prefectureName` が null のモデルで描画される。デモから実測位への切り替えで、偽の県境越え表示は出ない。
- [ ] `stop()` の中で、`evenG2Adapter.clear()` より前に、`area.prefectureName` が null のモデルで `render()` が呼ばれる。呼ばれた順番とモデルは、フェイクのアダプタに記録して確かめる。
- [ ] `stop()` から `start()` に再開しても、停止前の候補の回数を引き継がない。再開した直後の最初の `render()` にも、古い県名は無い。
- [ ] 結合: 県 A×3 → 県 B×3 → 測位なしで 10 秒（フェイクタイマーとフェイクの時計を進める）→ 範囲外×3 を流す。描画されたモデルの `formatAreaText(area)` が、A → →B → B → '' と変わる。
- [ ] 期限切れの再描画: B に確定した後、`logger.log` の回数は増えず、10 秒後にもう一度 `render` が呼ばれて `isCrossing` が false になる。フェイクの時計を 1 時間戻しても、10 秒のタイマーで終わる。
- [ ] lookup が例外を投げても、`onLocationUpdate` は呼ばれる（`latestSample` が更新される）。`captureRuntimeError` に、sample も県名も渡らない。
- [ ] `areaLookup` を指定しなければ、`area` は undefined で、ほかの動作は変わらない。
- [ ] `hud-renderer-area.test.ts`: `area` がモデルに入る。`rawFormattedText` に県名が含まれない。
- [ ] `even-g2-adapter-log-output.test.ts`: `HybridEvenG2Adapter.render` に `{ logOutput: false }` を渡すと、`'[EvenG2 HUD Output]'` の `console.log` が出ない（spy で確認）。省略すると、今までどおり出る。
- [ ] `telemetry-area.test.ts`: `createEstimationTelemetryEvent` に、`area` を持つ `EstimationLogEntry` を渡しても、出力の JSON 文字列に県名も `area` も含まれない。

**完了条件:** 自分のテストファイルが通る。

---

### Task 4: グラス（Even G2 アダプタ）

**触るファイル:**
- 変更: `src/infrastructure/even-g2/even-g2-adapter.ts`、`src/infrastructure/even-g2/bridge-operation.ts`
- 変更・新規テスト: `tests/even-g2/even-g2-adapter.test.ts`（既存のページ定義のテスト）、`tests/even-g2/even-g2-adapter-area.test.ts`（新規）

**内容:** spec の「表示 → グラス」の節のとおり。
- **ページ定義**:
  - `area` コンテナを追加する。
  - footer の幅を 392 に変える。
  - `containerTotalNum` を、作成時と再構築時の両方で 5 にする。
- **送信**:
  - `pushTextContainers` で、`formatAreaText((this.lastModel ?? model).area)` の文字列を作る。
  - `lastAreaContent` と比べて、変わったときだけ送る。
  - `false` が返ったら、`lastAreaContent` を更新しない（次のフラッシュで再送される）。
  - 再接続のときは、`lastAreaContent` を空に戻す。
- **操作の種類**:
  - `BridgeOperationKind` に `'text-area'` を追加する。
  - `slowWarnMsFor` では、テキスト用のしきい値に入れる。
- **エラーの正規化**: spec に書いた `async` 関数の形で行う。
- **操作の記録**: ほかのテキストコンテナと同じ扱いにする（spec の「操作の記録」）。

**テスト:**
- [ ] 作成時と再構築時のページ定義が、次を満たす。
  - テキスト 4 つと画像 1 つで、合計 5。
  - `zOrderIndex` が 1〜5 で、重複しない。
  - `isEventCapture: 1` は header だけ。
  - `area` の座標と大きさが正しい。
  - footer の幅が 392。
- [ ] `isCrossing: true` のモデルを描画すると、`containerID: 5` に `→埼玉県` が送られる。
  - 同じ内容なら、再送しない。
  - footer の文字列は、変更前と同じ形式のまま。
- [ ] 県名から範囲外（`prefectureName` が null）に変わると、`containerID: 5` に `''` が送られる。
- [ ] footer の送信を待っている間に、別のモデル（`isCrossing: false`、または別の県 C）で `render()` が呼ばれると、そのフラッシュの `area` には新しいモデルの文字列が送られる。
- [ ] `area` の `textContainerUpgrade` が `false` を返すと、次のフラッシュで再送される。
- [ ] 再接続（ページの作り直し）の後に、`area` が再送される。
- [ ] 県名を含む例外（`new Error('failed: 埼玉県')`）で、`area` の更新を失敗させる。失敗のさせ方は 3 通り（reject、同期の throw、ストールの後の遅延 reject）。
  - どの場合も、次のどこにも `埼玉県` が渡らない: テレメトリの sink、`getBridgeDiagnostics().operation.lastError`、`console.warn` の引数（spy で確認）、`captureRuntimeError`。
  - 同期の throw の場合は、`lastError === 'text-area upgrade failed'` であることも確かめる（正規化した失敗が記録されていること）。
- [ ] 既存の even-g2 のテスト（session-epoch、transport-watchdog、recovery）が通る。

**完了条件:** 自分のテストファイルと、既存の `tests/even-g2/` のテストが通る。

---

### Task 5: スマホ、プレビュー、出典、デモ、配線、文書

**触るファイル:**
- 変更:
  - `index.html`、`src/index.css`、`src/main.ts`
  - `src/ui/home-status-card.ts`、`src/app/bootstrap.ts`
  - `README.md`、`docs/HUD_UI_UX_REQUIREMENTS.md`、`docs/superpowers/specs/2026-09-08-phone-ui-redesign-design.md`
- 新規: `src/ui/area-demo-points.ts`
- 新規テスト: `tests/ui/area-demo-points.test.ts`、`tests/ui/attribution.test.ts`、`tests/app/bootstrap-area.test.ts`
- 変更テスト: `tests/ui/home-status-card.test.ts`

**内容:**
- **`bootstrap.ts`**:
  - `src/data/admin/prefectures.json` を静的 import する。
  - `parseAdminBoundaryFile` を try/catch で呼ぶ。成功したら、`new PolygonAreaLookup(...)` を `AppControllerOptions.areaLookup` に渡す。
  - 失敗したら、`areaLookup` を渡さずに起動する（県表示だけを無効にする）。`console.warn` に固定の文言を出す。
  - この部分は、`createAreaLookup(raw: unknown): AdministrativeAreaLookup | undefined` として切り出し、テストできるようにする。
- **`home-status-card.ts`**:
  - `buildHomeStatusView(model, sync)` が、`areaText = formatAreaText(model?.area)` を返すようにする。
  - `applyHomeAreaRow(view, row, label)` を追加する（spec の「スマホ」）。
- **`main.ts`**:
  - `renderHomeStatus` から、`applyHomeAreaRow` を呼ぶ。
  - `updateViewportDOM` で、`#hud-area` に `formatAreaText(model.area)` を入れる。
  - `県境デモ` のボタンを配線する。
- **`index.html`**:
  - カードの 3 行目（`#status-area-row`、最初は `hidden`。中に `#status-area`）
  - プレビューの footer に `#hud-area`
  - ホーム画面の下部に、出典の `<p class="data-attribution">`
  - デバッグ画面の既存のデモのボタンの隣に、`県境デモ` ボタン（`#btn-replay-area`）
- **`index.css`**:
  - 3 行目と出典の見た目。既存のカードの行のスタイルに合わせる。
  - 出典は補助テキストにするが、読める大きさにする。
- **県境確認用のデモ**（`src/ui/area-demo-points.ts` の `AREA_DEMO_POINTS`。`main.ts` の既存の `DemoGpsReplayerProvider` に渡す）:
  1. 蒲田駅周辺の東京都内（例: 35.5626, 139.7161 付近）を 4 点
  2. 川崎駅周辺の神奈川県内（例: 35.5313, 139.6969 付近）を 14 点。越境した後も同じ県に 10 秒以上とどまるので、矢印が消えるところまで見られる。最長の県境越え表示 `→神奈川県` も、ここで出る。
  3. 収録範囲の外（例: 仙台 38.26, 140.88）を 4 点
  - `DemoGpsReplayerProvider` は測位ごとに `Date.now()` を付けるので、重複の除外には掛からない。座標をずらす必要は無い。
  - 測位列は、最後まで行くと先頭に戻る。範囲外の後は、ふたたび `東京都` になる（範囲外からの確定なので、矢印は出ない）。
- **`README.md`**: 「データの出典」の節を追加する。spec の文言（N02 と N03、国土交通省、基準日、原典の URL、CC BY 4.0 とその URI、加工したこと）を入れる。
- **`docs/HUD_UI_UX_REQUIREMENTS.md`**:
  - §13 FOOTER の節に、県表示を追記する（`area` コンテナ、位置、文字列の規則）。footer の行の区画（左 0〜392 は距離と測位状態、右 392〜552 は県表示）と、将来の区画の案も書く。
  - 既存の逸脱（x=0、測位状態の位置、下端が安全領域を超えること）を、注記として明記する。
  - §3、§5、§25 に、次の注記を入れる: 「県表示は footer の行の補助情報として Page 1 に置く（Issue #54、要確認）」。
- **phone-ui spec**: カードの定義を 3 行に更新する。

**テスト:**
- [ ] `buildHomeStatusView`: `area` があれば `areaText` が `東京都`、`isCrossing` が true なら `→東京都`、モデルが null や `area` が undefined なら `''` になる。
- [ ] `applyHomeAreaRow`: フェイクの行要素とラベル要素に、`''` → `東京都` → `''` の順に渡すと、行が hidden → 表示 → hidden と切り替わり、ラベルの文字列も更新される。
- [ ] `index.html` の `#status-area-row` が、最初から `hidden` 属性を持つ（文字列で確かめる）。
- [ ] `bootstrap-area.test.ts`:
  - `createAreaLookup` に壊れたデータ（`{}`）を渡すと、undefined を返し、例外は出ない。
  - コミット済みの JSON を渡すと、lookup を返す。
- [ ] `area-demo-points.test.ts`: `AREA_DEMO_POINTS` をコミット済みの境界データで判定すると、東京都×4 → 神奈川県×14 → outside×4 になる。
- [ ] `attribution.test.ts`: `index.html` の出典欄と `README.md` の出典の節に、次の文字列がすべて含まれる（ファイルを読んで確かめる）。
  - `国土数値情報`、`国土交通省`、`N02-23`、`行政区域`、`N03`、`2026年1月1日`
  - `CC BY 4.0`、`加工`
  - 原典の URL（テキスト）、ライセンスの URI `https://creativecommons.org/licenses/by/4.0/`

**完了条件:** 自分のテストファイルが通る。

---

## メインセッションの作業（段階 C の後）

- 全体のゲートを通す。
- 次のものを計測して、実装レポートに書く。
  - `pnpm build` のメインのバンドルの増分（生のサイズと gzip 後）
  - `pnpm ehpack` で作った `.ehpk` のサイズの増分
  - `prefectures.json` の `JSON.parse` にかかる時間（Node で 10 回計測した中央値）
- 生のサイズの増分が 1 MB を超えたら、spec の「配布方式」に戻って、データ形式を見直す。

## 手動確認（レビュー担当が実行する。dev 環境は無いので、ローカルで行う）

1. **シミュレータ**: `pnpm dev:web` と `pnpm exec evenhub-simulator http://localhost:5173 --automation-port 9898` を、別々に起動する。
   - **ページの作成**: `/api/console` で、`createStartUpPageContainer result` が success（0）であること。5 コンテナで、`area` の初期値は `''`。
   - **再構築**: 作り直しの経路（`page-recover`）でも成功すること。シミュレータで起こせない場合は、残課題として報告する。
   - **県境デモ**: デバッグ画面の「県境デモ」を開始したら、ホーム画面に戻る（スマホのカードはホーム画面にある）。グラス画面の右下（x=392）と、スマホのカードの 3 行目が、次の順に変わること。
     1. 開始から 3 秒ほどで `東京都`
     2. 神奈川県に入って 3 点目で `→神奈川県`（最長の県境越え表示）
     3. その 10 秒後に `神奈川県`
     4. 範囲外の 3 点目で空欄（カードの 3 行目は非表示）
     5. 先頭に戻ると `東京都`（矢印なし）
   - 確認は、automation API の `/api/screenshot/glasses` と `/api/screenshot/webview` で、段階ごとにスクリーンショットを取って行う。
   - 既存の項目（路線名、方向、速度、前駅・次駅、距離、測位状態）が、県表示と重ならずに表示されること。
2. **互換性（受入条件 9）**:
   - `.env` の `VITE_RAILWAY_DATA_BASE_URL` を、公開中の R2（`latest.json` が v1.6.0 を指すもの）に向けて起動する。
   - データセット v1.6.0 が読み込まれること（デバッグ画面のデータセットの表示で確かめる）と、小田急線デモで路線判定が今までどおり動くことを確かめる。
   - 配布済みのアプリ 0.1.6 は、データセットにもスキーマにも変更が無いので、影響を受けない（差分で確認する）。
3. **出典**: ホーム画面の下部に出典が表示され、幅 320 px でも読めること。
4. **リリース前の実機確認**（パイプラインの外。残課題として報告する。リリースの必須ゲート）:
   - 5 コンテナのページが作成でき、再構築もできること。
     - `content: ''` での作成が拒否されたら、spec の代替（`' '`）に切り替える。
   - 県境デモの `→神奈川県` が、ほかの全項目と同時に表示された状態で、1 行で読めること。
   - 県表示の文字の大きさが、既存の footer の文字（18 px 以上）と同じであること。
   - `→` と、13 都県名の字形が出ること。
   - 幅 392 にした footer が、折り返さないこと。
   - 範囲外になると、県表示が消えること。
   - 県表示の文字が、欠けずに読めること。
     - 合格の基準は、同じ行にある既存の footer の文字と同じように見えること。
     - footer の行（y=248〜288）の下端が安全領域（y=272）を超えるのは、既存の逸脱で、今回は直さない（spec の「範囲外」）。
   - ネットワークに接続していない状態で `.ehpk` を起動しても、最初の有効な測位 3 回で県が確定すること。
