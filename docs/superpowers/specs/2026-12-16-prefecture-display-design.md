# 現在地の都道府県表示と県境越えの通知

日付: 2026-12-16
ブランチ: `feature/issue-54-prefecture-display`
Issue: #54

## 目的

乗車中に「いまどの都道府県にいるか」を、スマホのホーム画面とグラス（Even G2）の常用画面に表示する。県境を越えたら表示を切り替え、切り替えた直後の 10 秒間は `→埼玉県` のように、越えたことがわかる形で出す。

判定は端末内だけで行う。オフラインで動き、位置情報も県名も外部へ送らない。受入条件は Issue #54 の本文を正とする。この spec は、それを満たすための方式と構成を決める。

## 決定事項と前提

この表の値は、いずれも定数または純関数の差し替えで変えられる。

| 項目 | 決定 | 根拠 |
| --- | --- | --- |
| 判定方式 | 測位の緯度経度で、都道府県ポリゴンの内外判定を行う | 路線判定に依存しない。受入条件が測位単位で書かれている。データセットに手を入れない |
| 境界データの元 | 国土数値情報 行政区域データ N03 の 2026-01-01 版（CC BY 4.0）。都道府県別の zip を展開した GeoJSON を、13 都県と隣接 4 県の分だけ使う | オフラインで判定でき、市区町村コードも含むので将来の拡張に使える |
| 収録する都県 | 範囲（緯度 34.5〜37.75、経度 138.0〜141.5）に一部でもかかる都県を、生成時に計算で求める。現在の結果は 13 都県: 06 山形、07 福島、08 茨城、09 栃木、10 群馬、11 埼玉、12 千葉、13 東京、14 神奈川、15 新潟、19 山梨、20 長野、22 静岡 | 範囲は、鉄道データセットの範囲（`src/etl/adapters/mlit-adapter.ts:20`）と同じ。隣接する 04 宮城（南端 37.773）、16 富山、21 岐阜、23 愛知も入力に含め、範囲にかからないことを生成時に確かめる |
| 加工 | mapshaper 0.8.23（版を固定）で、「境界データの生成」の節に書いたコマンド列を実行する。順番は、市区町村を都道府県単位に結合 → 範囲で切り抜き → 境界を共有したまま Douglas-Peucker 法で単純化（許容誤差 20 m）→ 1 万 m² 未満の細片を除去 → 座標を小数 5 桁に丸める | 実測（下の「単純化の誤差」）で、許容誤差 20 m なら線路上の誤判定が約 1.3 km 分にとどまる。隣り合う県との間に、重なりも隙間もできない |
| 配布方式 | 生成物 `src/data/admin/prefectures.json` をコミットし、アプリに静的 import で同梱する | データセットの再公開もスキーマ変更も要らない（受入条件 9）。最初の測位から必ず判定できる |
| 判定に使う測位 | `accuracyMeters` が有限で 200 m 以下の測位。直前の測位と `timestampMs`・緯度・経度がすべて同じものは、重複として無視する | 受入条件の定義どおり。既存の GPS 採用しきい値（`maxGpsAccuracyMeters` = 500 m）とは別に持つ |
| 確定の回数 | 同じ判定結果が 3 回続いたら確定する | 受入条件 4 |
| 県境越え表示の長さ | 10 000 ms。確定した時点からタイマーで数え、タイマーが発火したら終わらせる | 受入条件 3。端末の時計（`Date.now()`）が進んだり戻ったりしても、長さが変わらないようにする |
| グラスでの表示位置 | 新しいテキストコンテナ `area`（id 5）。x=392、y=248、幅 160、高さ 40。右端は 552 px で、HUD 要件 §4 の安全領域の右端と一致する | 県表示の位置を固定し、既存の項目を動かさない。シミュレータで、最悪ケースが収まることと、空文字で更新すると表示が消えることを確認した |
| スマホでの表示位置 | 「現在の乗車」カードの 3 行目 | 既存の 2 行は変えない |
| モデル | `HudViewModel.area?: { prefectureName: string \| null; isCrossing: boolean }`。任意項目で、無い場合は未確定と同じに扱う | 時刻を載せないので、表示面は時計を扱わずに済む。県境越え表示の終わりは、AppController のタイマーがモデルを差し替えて再描画することで反映する。任意項目にするのは、モデルを手で組み立てている既存のテスト 8 ファイルを変えずに済ませるため |
| 重複した測位の除外（要件外の決定） | 直前に受け取った測位と `timestampMs`・緯度・経度がすべて同じものは数えない | `getCurrentPosition` と `watchPosition` が、同じキャッシュ位置を返すことがあるため。同じ地点の 1 回の測位を 2 回と数えないようにする |
| 停止の扱い（要件外の決定） | `stop()` は、県判定のセッションの終わりとして扱い、確定値・候補・県境越え表示をすべて捨てる。停止の直前に、県表示を消すための BLE 更新が 1 回増える（応答が無ければ、停止が最大 5 秒遅れる） | 停止の前の候補の回数や県境越え表示を、再開後に引き継がないため。停止の遅れは、既存のテキスト操作のウォッチドッグの範囲に収まるので許容する |
| 出典の表記（要件外の決定） | 受入条件 8 は N03 の出典だけを求めているが、まだどこにも書かれていない N02（鉄道データ）の出典も、同じ欄に書く | 両方とも CC BY 4.0 で、どちらも表記が必要なため |
| 失敗の隔離 | 県判定の失敗は、既存の路線 HUD に波及させない。`observe` の例外は捕まえて、`onLocationUpdate` は必ず呼ぶ。境界データの読み込み（`parseAdminBoundaryFile`）に失敗したら、県表示なしで起動する | 受入条件 5 の「ほかの表示は今までどおり動く」 |
| 将来の拡張 | 判定は `AdministrativeAreaLookup` インターフェースの裏に置く | 市区町村表示のときに、データの元（H3 タイルごとの行政区域など）を差し替えられる |

**要確認（作成者の判断を仰ぐ）**: HUD 要件の「Page 1 に追加する場合は優先順位を見直す」と、§3「情報ブロックは最大 4 個」との関係。この spec では、県表示は footer の行の中の補助情報で、情報ブロックとしては footer に含まれる、と解釈した。Issue #54 が常用画面への表示を求めているので、Page 2 ではなく Page 1 に置く。

## 現状

- **都道府県の情報**: アプリにもデータセットにも、都道府県や市区町村の情報は無い。都道府県名が出てくるのは、カバレッジレポート用の 1都6県の固定リスト（`src/etl/coverage-reporter.ts:43`）だけ。
- **測位の入口**: 測位は、`AppController.activateLocationProvider` のコールバック（`src/app/app-controller.ts:384`）で世代チェックを通ってから、`onLocationUpdate` に渡る。
  - `onLocationUpdate` は、再検出、ロック、解除の操作（`app-controller.ts:175-205`）から、同じ `latestSample` を引数にして再実行される。
- **リセット**: `resetEstimationState` を呼ぶのは、`switchLocationProvider`（`app-controller.ts:304`）と、プロバイダの起動失敗（`app-controller.ts:404`）だけ。`stop()` は呼ばない。
- **描画**:
  - 描画は 1 秒ごとの `onRenderTick`（`app-controller.ts:545`）で行う。`HudRenderer.createViewModel` がモデルを作り、`evenG2Adapter.render` と `logger.log` に渡す。
  - `logger` の購読者は、スマホのカード、デバッグ画面、乗車履歴（`src/main.ts:494`）。
- **グラス**:
  - グラスのページは 4 つのコンテナでできていて、すべてに `zOrderIndex` を指定している（`even-g2-adapter.ts:693-750`）。
  - 作成時（`:344`）と再構築時（`:807`）に、`containerTotalNum: 4` を渡す。
  - テキストの更新は、内容が前回と変わったときだけ送る（`lastHeaderContent` などで比較）。
- **`rawFormattedText`**: 描画のたびに `console.log` される（`even-g2-adapter.ts:430`）。`Sentry.init` は既定の統合を外していないので、console のパンくずとして記録されうる。
- **Sentry の除去**: `beforeSend` の除去はキー名で行う（`latitude`、`longitude`、`lat`、`lon`、`rawLocation`、`location`。`src/infrastructure/observability/sentry.ts:8`）。

## 制約

- **HUD 要件**（`docs/HUD_UI_UX_REQUIREMENTS.md`）:
  - 各領域は 1 行。
  - 文字は 18 px 以上。
  - 点滅やスクロールはしない。
  - 文字列が変わったときだけ再描画する。
- **Even Hub SDK 0.0.12**:
  - `containerTotalNum` は 1〜12、テキストコンテナは 8 個まで。
  - `zOrderIndex` を 1 つでも指定したら、すべてのコンテナに一意の値を指定する（指定が欠けると `MISSING_Z_ORDER_INDEX` で拒否される）。
  - `isEventCapture: 1` のコンテナは 1 つだけ。
  - テキストは左揃えだけで、フォントは等幅ではない。字形の無い文字は、何も表示されない。
  - テキストコンテナの文字の大きさは SDK で指定できず、ファームウェアの 1 種類のフォントを全コンテナで共有する。そのため県表示の文字は、既存の footer と同じ大きさ（HUD 要件の 18 px 以上）になる。
- **シミュレータでの実測**（`evenhub-simulator` 0.8.0。automation API でグラスの画面を取得した）:
  - `→` と 13 都県名に使う漢字は、すべて描画される。
  - 採用した座標（左 x=0・幅 392 に footer の文字列、右 x=392・幅 160 に県表示）で、最悪ケースが重ならずに 1 行に収まる。最悪ケースは `次まで 123.4km`＋空白 15 文字＋`再検出中` と `→神奈川県` の組み合わせ。
  - footer の文字列の右端は、最長でも約 300 px。
  - 県表示を `埼玉県` から `''` に更新すると、表示が消える。
  - シミュレータのフォントは、実機と完全には一致しない。実機での確認は、リリース前の手動確認項目として残す。
- **テスト環境**: Node 環境で、jsdom は無い。DOM は差し込める最小のインターフェースにして、手書きのフェイクで検証する。
- **#90**（Open PR、データセット生成の変更）: `src/etl/` と `src/scripts/build-kanto-dataset.ts` には手を入れない。境界データの生成は、別のスクリプトにする。

## 単純化の誤差（実測）

N02-23 の全路線を約 20 m 間隔でサンプリングし（範囲内で 444,146 点）、単純化前の N03（結合と切り抜きだけをしたもの）と判定結果を比べた。

| 許容誤差 | 別の県に変わった点 | 線路長に換算 | 県 → 該当なし | 該当なし → 県 | 重なり | JSON |
| --- | --- | --- | --- | --- | --- | --- |
| 5 m | 32 | 約 0.6 km | 3 | 0 | 0 | 1.9 MB |
| 10 m | 45 | 約 0.9 km | 15 | 6 | 0 | 1.2 MB |
| **20 m** | 63 | 約 1.3 km | 12 | 2 | 0 | 776 KB（gzip 後 222 KB）※ |
| 50 m | 133 | 約 2.7 km | 60 | 14 | 0 | 396 KB |

- **表の数値について**:
  - 「線路長に換算」は、点の数に 20 m を掛けた概算。各線分のサンプル間隔で重み付けすると、20 m 版は約 0.95 km になる（Codex による再計算）。
  - 「重なり」は、サンプル点の上で 2 県に当たった件数。
  - ※ JSON のサイズは試作した GeoJSON のもの。独自形式の生成物のサイズは、実装後に実測して実装レポートに書く。
  - 再現の手順: `/tmp/issue-54/eval/eval2.mjs <N02 の RailroadSection.geojson> <単純化前> <単純化後...>`。この評価は、Task 2 の生成スクリプトにも組み込む。
- **どこでずれるか**: 線路が県境の近くを並行して走る区間（町田・相模原の周辺など）に集中する。これは単純化による境界の系統的なずれで、3 回連続のヒステリシスでは吸収できない。
- **切り替わる位置の差**: Codex の照合では、小田急小田原線と京王相模原線の代表区間で、3 回連続の確定を適用した後の県の切り替わる順番は単純化前と一致した。切り替わる位置の差は最大で約 24 m だった。
- **金沢シーサイドライン**: 「神奈川県 → 該当なし」が約 60 m 続く区間がある。進入する前に神奈川県が確定していれば、該当なしは無視されるので表示は変わらない。未確定のまま進入した場合は、初回の確定がその分遅れる。
- **駅の判定**: 範囲内にある N02 の駅 3,071 件で、単純化前に判定できた駅が単純化後に悪化した例は 0 件だった。
- **単純化前でも該当なしになる点**: 489 点（約 10 km）ある。河口の橋梁や埋立地の境界未定地と考えられる。

## データ形式（`src/data/admin/prefectures.json`）

```ts
type AdminBoundaryFile = {
  schemaVersion: 1;
  source: {
    dataset: 'N03';                  // 国土数値情報 行政区域
    edition: '2026-01-01';           // 基準日
    url: string;                     // 原典の URL（ダウンロードページ）
    license: 'CC BY 4.0';
    files: { name: string; sha256: string }[]; // 入力した GeoJSON 全部（隣接県を含む。現在は 17 件）のファイル名と SHA-256。ファイル名の昇順
    tool: string;                    // 'mapshaper 0.8.23'
    simplifyMeters: 20;
  };
  bbox: [number, number, number, number];      // [minLon, minLat, maxLon, maxLat]。収録範囲は [138.0, 34.5, 141.5, 37.75]
  prefectures: {
    code: string;                    // 都道府県コード 2 桁（'13'）
    name: string;                    // '東京都'
    bbox: [number, number, number, number];
    polygons: number[][][];          // polygon → ring → [lon, lat, lon, lat, …]（先頭のリングが外周、残りが穴）
  }[];
};
```

都道府県の並びは、コードの昇順にする。生成物は決定的にする（同じ入力からは、バイト単位で同じ出力になる）。

**型の入口**: JSON を静的 import すると、TypeScript はリテラル型やタプル型を推論しない（`schemaVersion` は `number`、`bbox` は `number[]` になる）。そのため `parseAdminBoundaryFile(raw: unknown): AdminBoundaryFile`（`src/domain/area/admin-boundary-file.ts`）を入口にする。
- 実行時に、`schemaVersion === 1`、`bbox` と各県の `bbox` が長さ 4 の数値配列であること、`polygons` の各リングが偶数長で 8 以上（4 点以上）であること、を確かめる。
- 形が違えば例外を投げる。
- `bootstrap.ts` と、境界データのテストは、必ずこの関数を通す。

## 判定ロジック

### `AdministrativeAreaLookup`（`src/domain/area/`）

```ts
type AreaLookupResult =
  | { kind: 'prefecture'; code: string; name: string }
  | { kind: 'outside' }        // 収録範囲の外
  | { kind: 'unmatched' };     // 収録範囲の内側だが、どの県にも当たらない、または 2 県以上に当たる

interface AdministrativeAreaLookup {
  lookup(latitude: number, longitude: number): AreaLookupResult;
}
```

`PolygonAreaLookup` が、`AdminBoundaryFile` からこれを実装する。手順は次のとおり。

1. 収録範囲の外なら `outside` を返す。範囲の境界ちょうど（緯度 34.5 や 37.75、経度 138.0 や 141.5）は内側として扱う。
2. 各県の `bbox` で絞り込む。
3. 当たり集合を作る。次のどちらかを満たす県を「当たり」とする。(a) 点がその県のリング（外周・穴）の辺の上（端点を含む。許容誤差は座標 1e-9 度）にある。(b) 偶奇規則で内外判定をして、外周の内側にあり、どの穴にも入っていない。
4. 当たった県がちょうど 1 つなら `prefecture`、0 個か 2 個以上なら `unmatched` を返す。

県同士の共有境界（両県の辺の上）は 2 県が当たるので `unmatched` になる。ある県の辺の上で、かつ別の県の内部にある点も 2 県が当たるので `unmatched` になる。1 県だけが持つ外周（収録範囲の矩形で切り抜いた外枠や海岸線）や穴の縁の上の点は、その県だけが当たるので、その県の `prefecture` になる。

検証用に、`hitCodes(latitude, longitude): string[]`（当たった県コードを、`unmatched` にまとめる前の形で全部返す）も公開する。生成時の検証とテストで、重なりを数えるのに使う。

複数の県が共有する境界の辺（または頂点）の上にある点は、辺の判定で両県が当たるため必ず `unmatched` になり、確定の回数を動かさない。浮動小数の丸めで片方の県に当たる、ということは起こさない（`hitCodes` は辺の判定をせず、偶奇規則の結果だけを返す）。結果は入力の順番に依存しない。生成スクリプトの駅検証は、単純化前後の両方に同じ当たり集合の規則（辺の上＋偶奇規則）を使って比べる。

### 時計

県境越え表示の期限は、tracker の中だけで扱う。時刻は、`AppControllerOptions.areaNow?: () => number`（既定は `() => performance.now()`、単調時計）から取る。

- モデルにも表示面にも、時刻は渡さない。
- テストでは、`areaNow` にフェイクの時計を注入する。vitest のフェイクタイマーは、既定では `performance.now()` を進めないため（`vi.advanceTimersByTime` を呼んでも進まない）。
- 測位の `timestampMs`（プロバイダの時計）は、重複の除外にだけ使う。

### `PrefectureTracker`（`src/domain/area/prefecture-tracker.ts`）

時刻を引数で受け取る、純粋なクラスにする。

```ts
// 内部で確定している値。'outside' は「範囲外」が確定したことを表す
type ConfirmedArea =
  | { kind: 'unconfirmed' }
  | { kind: 'outside' }
  | { kind: 'prefecture'; code: string; name: string };

class PrefectureTracker {
  constructor(lookup: AdministrativeAreaLookup, options?: { requiredConsecutive?: number; maxAccuracyMeters?: number; crossingDisplayMs?: number });
  observe(sample: LocationSample, nowMs: number): { changed: boolean };
  snapshot(nowMs: number): HudAreaState;  // { prefectureName, isCrossing }
  expireCrossing(): void;                 // 期限のタイマーから呼ぶ。県境越え表示を、時計によらず終わらせる
  crossingUntilMs(): number | null;       // タイマーをかけるための参照（tracker の時計の値）
  reset(): void;
}
```

`observe` は、次の順番で評価する。どこかで「無視」になったら、そこで終わり、`changed: false` を返す。Issue の受入条件の用語定義を、そのまま実装する。

1. **重複**（要件外の決定）: 直前に受け取った測位と `timestampMs`・緯度・経度がすべて同じなら、無視する。
   - 「直前に受け取った測位」は、2 以降で無視された測位も含めて、`observe` に渡された最後の測位を指す。比べた後で、今回の測位に置き換える。
   - 時刻が戻った測位は、捨てない。プロバイダごとに時計の元が違う（Even App の `location.timestamp`、ブラウザの `pos.timestamp`、どちらも無ければ `Date.now()`）ので、「前回より古いものを捨てる」規則にすると、未来の時刻が 1 件来ただけで止まってしまう。
2. **精度**: `accuracyMeters` が有限でない、または 200 を超えるなら、無視する。
3. **判定**: `lookup` の結果を候補値にする。
   - `prefecture` は県コードに、`outside` は「範囲外」になる。
   - `unmatched` は無視する。
4. **確定値と同じとき**: 候補値が確定値と同じなら、候補とその回数を消す（回数 0）。
   - 確定値が `outside` のときに、さらに「範囲外」が来た場合も、ここに当たる。
   - 確定値が `unconfirmed` のときは、どの候補値とも一致しない。
5. **確定値と違うとき**:
   - 候補値が直前の候補と同じなら、回数を 1 増やす。
   - 違うなら、その候補値で回数を 1 から数え直す。
6. **確定**: 回数が 3 に達したら、その値で確定し、候補を消して、`changed: true` を返す。
   - 県 A から別の県 B: `crossingUntilMs = nowMs + 10000`。
   - `unconfirmed` から県、または `outside` から県: `crossingUntilMs = null`（県境越えとして扱わない）。
   - 県から `outside`、または `unconfirmed` から `outside`: `crossingUntilMs = null`。

`snapshot(nowMs)` の返り値:
- 確定値が `prefecture` なら、`prefectureName` に県名を入れる。それ以外は null。
- `isCrossing` は、内部の `crossingUntilMs` が null でなく、かつ `nowMs` がそれより前のときだけ true。
- `crossingUntilMs` が `nowMs` 以下なら、内部の値を消す（期限を過ぎた値は破棄する）。

`expireCrossing()` は、内部の `crossingUntilMs` を消す。期限のタイマーから呼ぶので、表示中に端末の時計が戻っても、県境越え表示は 10 秒（タイマーの時間）で必ず終わる。

`reset()` は、すべての状態（確定値、候補、回数、期限、直前に受け取った測位）を初期値に戻す。

### 表示文字列 `formatAreaText(area)`（`src/domain/area/format-area-text.ts`）

時刻を取らない純粋関数にする。

| 状態 | 文字列 |
| --- | --- |
| `area` が undefined、または `prefectureName` が null | `''` |
| `isCrossing` が true | `→${prefectureName}` |
| それ以外 | `${prefectureName}` |

## AppController への組み込み

- **入力**:
  - `activateLocationProvider` のコールバックの中で、世代チェックの直後、`onLocationUpdate` を呼ぶ前に、`this.prefectureTracker.observe(sample, this.areaNow())` を同期的に呼ぶ。
  - この呼び出しは try/catch で囲む。例外が出ても `onLocationUpdate` は必ず呼ぶ。例外は `captureRuntimeError(error, 'area-observe')` で報告する。sample も県名も渡さない。
  - `onLocationUpdate` の中では呼ばない。こうすると、再検出・ロック・解除による再実行では数えない。
  - `onLocationUpdate` を直接呼ぶテストやデモの経路は、新しい公開メソッドを経由させない。デモ再生は、`main.ts` の `DemoGpsReplayerProvider` がプロバイダとして測位を流すので、プロバイダの経路に乗る。
- **リセット**:
  - `resetEstimationState` の中で `prefectureTracker.reset()` を呼ぶ。プロバイダの切り替えと起動失敗の 2 か所で呼ばれる。
  - `stop()` でも `reset()` を呼ぶ（要件外の決定）。停止は、そのセッションの終わりとして扱い、停止の前の候補の回数や期限を、再開した後に引き継がない。
  - どの場合も、リセットと同時に `currentViewModel` の `area` を、新しいオブジェクト `{ prefectureName: null, isCrossing: false }` に差し替える。これで、停止中のスマホのカードや、再開した直後の `connectEvenG2InBackground` の描画（`app-controller.ts:250`）に、古い県名が残らない。
  - そのうえで `render(model, { logOutput: false })` を呼び、スマホのカードとグラスから県表示を消す。`stop()` では、`evenG2Adapter.clear()` より前に呼ぶ。`render()` はスマホの描画コールバックを同期で呼ぶので、停止した後のカードにも古い県名が残らない。
  - `AdaptiveLocationProvider` の中での Even App とブラウザの切り替えは、`AppController` から見ると同じプロバイダなので、リセットしない。
- **表示の即時更新と期限のタイマー**:
  - `observe` が `changed: true` を返したら、`currentViewModel` の `area` だけを `snapshot(this.areaNow())` で差し替えて、`evenG2Adapter.render(currentViewModel, { logOutput: false })` を呼ぶ。
    - `runRenderTick()` は呼ばない。呼ぶと、DR の推定、journey の更新、`logger.log`（乗車履歴とテレメトリ）が、1 秒の周期の外でもう 1 回走ってしまう。
    - `render()` は、スマホのカード（`onRenderCallback`）、デバッグ画面のプレビュー、グラスの 3 つを更新する。
  - `crossingUntilMs()` が null でなければ、`crossingUntilMs() - this.areaNow()` ms 後に発火する `setTimeout` をかける。
    - 発火したら、`prefectureTracker.expireCrossing()` を呼んでから、`area` を差し替えて `render(model, { logOutput: false })` を呼ぶ。
    - 期限の終了をタイマーで確定させるので、`setTimeout` が早めに発火しても、端末の時計が戻っても、正しく終わる。
  - `area` の差し替えは、常に新しいオブジェクトで行う（`{ ...this.currentViewModel, area: snapshot }`）。ログの購読者が、古いモデルへの参照を持っているため。
  - 即時描画とタイマーからの描画の `render()` には、`onRenderTick` と同じく `.catch` を付ける。
  - 県表示のためだけの描画（確定したとき、期限が切れたとき、リセットのとき）は、`render(model, { logOutput: false })` で呼ぶ。
    - `EvenG2Adapter.render` に、任意の第 2 引数 `options?: { logOutput?: boolean }`（既定は true）を追加する。false のときは、`'[EvenG2 HUD Output]'` の `console.log` を出さない。
    - 理由: このログには、路線名、前駅・次駅、次駅までの距離が入る。Sentry の console のパンくずに載るおそれがある（Sentry の初期化は、診断への同意とは独立している。`src/app/bootstrap.ts:45`）。
    - 1 秒ごとの通常の描画のログは、既存の挙動のまま変えない。追加の描画では、ログを 1 件も増やさない。
  - 新しく確定したとき、`reset()`、`stop()` のときは、そのタイマーを解除する。
- **モデル**: `onRenderTick` では、`HudRenderer.createViewModel` を呼ぶ行で `prefectureTracker.snapshot(this.areaNow())` を取って渡し（tick の冒頭の `now` は使わない）、`HudViewModel.area` に入れる。tick の冒頭で取らないのは、tick の途中の `await` の間に確定して即時描画した新しい県を、tick が古い値で上書きしないようにするため。

## 表示

### グラス（`even-g2-adapter.ts`）

- **ページ定義**: `createPageDefinition` に、`area` テキストコンテナを追加する。
  - 位置と大きさは x=392、y=248、幅 160、高さ 40。
  - `containerID: 5`、`containerName: 'area'`、`content: ''`、`isEventCapture: 0`、`zOrderIndex: 5`、`borderWidth: 0`、`paddingLength: 0`。
  - footer コンテナの幅を 576 から 392 に変える。
  - 作成時の `content` は `''`。
    - 空文字で更新すると表示が消えることは、シミュレータで確かめた。
    - 作成時に `''` を渡したページが作れるかは、まだ確かめていない。Phase 4 の手動確認（シミュレータ）と、リリース前の実機確認で必ず確かめる。
    - 拒否された場合は、作成時と空にするときの `content` を、半角空白 1 つ（`' '`）に変える。`formatAreaText` の `''` を、送る直前に `' '` に置き換える。
  - `containerTotalNum` を、作成時（`:344`）と再構築時（`:807`）の両方で 5 にする。
- **送信**:
  - `pushTextContainers` で、footer の後に `area` の文字列を `formatAreaText((this.lastModel ?? model).area)` で組み立てる。
    - 使うのは、送る直前の時点で最新のモデル（`this.lastModel`）。
    - 期限切れや別の県 C の確定は、AppController が新しいモデルで `render()` を呼ぶことで `lastModel` に反映される。そのため、BLE の待ちの間に期限が切れていたら通常表示の文字列を、C が確定していたら C を送る。
  - `textContainerUpgrade` が `false` を返したら、`lastAreaContent` を更新せず、次のフラッシュで再送する（ほかのコンテナと同じ）。
  - `lastAreaContent` と比べて、変わったときだけ `textContainerUpgrade` を送る。
  - 再接続のときは、`lastAreaContent` も `lastFooterContent` と同じように空に戻す（`:1176` 付近）。
- **エラーの正規化**: `area` の更新で `runNativeOperation` に渡す関数は、次の `async` 関数にする。
  ```ts
  async () => {
    try {
      return await this.bridge.textContainerUpgrade(new TextContainerUpgrade({ containerID: 5, containerName: 'area', content }));
    } catch {
      throw new Error('text-area upgrade failed');
    }
  }
  ```
  `async` 関数にするのは、同期の throw も reject に変えて、`runNativeOperation` の通常の失敗の経路（`recordNativeCompletion`）を必ず通すため（`even-g2-adapter.ts:894-900` は、渡した関数を同期で呼ぶ）。
  - これで、診断イベント（`emitBridgeOperation`）、`recordNativeCompletion`、遅れて完了したときの経路（`attachLateContinuation`）、`captureRuntimeError` のどれにも、送信した文字列が載らない。
  - この正規化は、`runNativeOperation` に渡す前の関数の中で行う。`runNativeOperation` の中にある 5 つの経路（`recordNativeCompletion`、epoch が古くなったときの `emitBridgeOperation`、`attachLateContinuation` の `console.warn` と `emitBridgeOperation`、呼び出し元の `catch` の `console.warn`）には、正規化済みの例外しか届かない。
  - `BridgeOperationKind`（`src/infrastructure/even-g2/bridge-operation.ts`）に `'text-area'` を追加する。
  - `slowWarnMsFor`（`even-g2-adapter.ts:1198` 付近）でも、`'text-area'` をほかのテキスト操作と同じしきい値に入れる。
  - header と segment の更新でも、駅名や路線名が同じ経路を通っている。これは既存の挙動で、今回は変えない。今回は、受入条件 7 にある「県名を新しく送らない」を満たすことだけを目的にする。
- **操作の記録**: `text-area` の操作は、ほかのテキストコンテナと同じ扱いにする。操作名と時刻は、診断の記録（テスターが同意した場合のテレメトリ、低速やストールの通知、Sentry のパンくず）に残る。外部向けの記録から外すことはしない。
  - 理由 1: 受入条件 7 が禁じているのは、位置情報と県名という中身を新しく外部へ送ること。操作のタイミングは、これに当たらない。
  - 理由 2: 同意済みの診断テレメトリは、もともと区間 ID、駅 ID、候補との距離を毎秒送っている（`src/infrastructure/telemetry/types.ts:193-222`）。県表示を更新した時刻から分かることは、それより粗い。
  - 理由 3: 経路ごとに除外しようとすると、変更が多くの経路（推定テレメトリの `currentOperation`、低速完了、遅延完了、描画のログなど）に広がり、得られるものに見合わない。
  - 中身（県名）は、上の「エラーの正規化」と、`rawFormattedText` に入れないことの 2 つで、どの経路にも載らない。
- **footer の文字列**（距離 + 空白 15 文字 + 測位状態）は変えない。
- **`rawFormattedText`**: 県名を入れない。グラスのテキストモード用の文字列で、`console.log` に出力されるため。

### スマホ

- **カード**:
  - `index.html` の「現在の乗車」カードに、3 行目 `<div id="status-area-row" class="status-row status-row-area" hidden><span id="status-area" class="status-area"></span></div>` を追加する。最初は `hidden` にしておく。
  - `buildHomeStatusView` に `areaText` を追加する。モデルが null のときは `''`。
  - `renderHomeStatus` は、`areaText` が空なら行を `hidden` にする。
  - この DOM への反映は、`applyHomeAreaRow(view, row: { hidden: boolean }, label: { textContent: string | null })` という小さな関数として `home-status-card.ts` に置く。行（`#status-area-row`）の `hidden` と、子の `#status-area` の `textContent` を更新する。`main.ts` から呼び、テストではフェイクの要素で、表示と非表示の切り替えを検証する。
- **デバッグ画面の HUD プレビュー**（`index.html:137` の `.hud-footer`）: `<span id="hud-area" class="footer-area brightness-tertiary"></span>` を追加し、`updateViewportDOM` で `formatAreaText(model.area)` の結果を入れる。
- **出典**:
  - ホーム画面の `secondary-links` の下に、`<p class="data-attribution">` を追加する。
  - 文言: 「出典: 国土数値情報（鉄道データ N02-23、行政区域データ N03 2026年1月1日時点）（国土交通省）を加工して作成。CC BY 4.0（https://creativecommons.org/licenses/by/4.0/）」。ライセンスの URI も書く（CC BY 4.0 §3(a)）。
  - 原典の URL は、リンク（`<a>`）にせず、テキストとして書く。Even App の WebView で外部ページに移ると、戻れなくなるおそれがあるため（未検証）。
  - README にも、同じ出典の節を追加する。

### プライバシー

- 県名と県コードは、表示する経路（`HudViewModel.area` → 各表示面）だけに流す。
- 次のものには入れない:
  - `rawFormattedText`
  - `console` への出力
  - テレメトリのイベント
  - Sentry のタグ、コンテキスト、パンくず
- `EstimationLogEntry.hudViewModel` には `area` が入る。ただし `createEstimationTelemetryEvent` は `hudViewModel` を参照していない（`src/infrastructure/telemetry/types.ts:165`）ので、外部には出ない。テストで、この状態を固定する。

## 境界データの生成（`pnpm build:admin`）

- **スクリプト**: `src/scripts/build-admin-boundaries.ts`。
- **入力**:
  - 環境変数 `MLIT_N03_DIR`: N03-20260101 の都道府県別 zip を展開した GeoJSON（`N03-20260101_XX.geojson`）を置いたディレクトリ。zip はスクリプトでは扱わず、手順書のとおり `unzip -j <zip> '*.geojson'` で展開しておく（新しい依存を増やさないため）。
  - 任意で `MLIT_N02_DIR`: 駅による検証と、線路上の不一致の集計に使う。
- **処理**:
  1. 入力ファイル（13 都県と、隣接する 04、16、21、23）の都道府県コードを読み、各県の範囲と収録範囲との交差を計算して、収録する県を決める。結果が、スクリプトに書いた期待値（13 都県）と一致しなければ失敗させる。入力に期待値の県や隣接県が欠けている場合も、失敗させる。
  2. mapshaper 0.8.23 の API（`applyCommands`）で、次のコマンド列を実行する。
     - 入力は、1 で決めた収録する県（13 都県）の GeoJSON だけにする。
     - 隣接県のファイルは、1 の交差の計算と出典の記録にだけ使い、mapshaper には渡さない。渡すと `-clip` の後の結果が変わり、評価した試作とずれる。
     - コマンド列は、試作と評価に使ったものと同じ。
     - `applyCommands` の出力には、`precision` を指定しても小数 5 桁を超える座標が残ることがある。独自の形式に変換するときに、すべての座標を明示的に小数 5 桁に丸める。
     - 生成時の検証（駅、重なり、線路上の集計）は、丸めた後の、書き出すものと同じデータで行う。Codex の再現では、丸めた後のデータが 20 m 行（63 / 12 / 2 / 0）と一致した。丸める前の GeoJSON では 61 / 12 / 2 / 0 だった。
     ```
     -i <入力の GeoJSON...> combine-files
     -merge-layers force
     -each 'pref=N03_007.slice(0,2)'
     -dissolve pref copy-fields=N03_001
     -clip bbox=138.0,34.5,141.5,37.75
     -simplify dp interval=20 keep-shapes
     -filter-slivers min-area=10000m2
     -o format=geojson precision=0.00001
     ```
     - 単純化前のデータ（判定の比較に使う）は、`-simplify` と `-filter-slivers` を外し、`precision` を指定せずに、同じ手順で作る。
     - mapshaper には型定義が無いので、`applyCommands` だけを宣言した `src/scripts/mapshaper.d.ts` を置く。
  3. 独自の形式に変換し、`src/data/admin/prefectures.json` に書き出す。
- **検証**（失敗したら終了コード 1）:
  - 県の間に重なりが無いこと。0.01° の格子状の検査点で、`hitCodes` が 2 件以上を返す点が 0 であること。
  - 駅の座標（`MLIT_N02_DIR` があれば N02 の全駅、無ければ `src/data/sample/stations.json`）を、単純化前と単純化後の両方で判定する。単純化前に県が決まった駅が、単純化後に別の県や該当なしに変わったら失敗させる。単純化前から該当なしの駅は、一覧を出力するだけにする。
- **出力**: `MLIT_N02_DIR` がある場合は、線路上のサンプル点の不一致の件数を、「単純化の誤差」の表と同じ形で出力する。20 m 行の値（別の県 63、県 → 該当なし 12、該当なし → 県 2、重なり 0）と一致することを、生成の完了条件にする。
- **決定性の確認**: 生成を 2 回続けて実行し、出力のバイト列が一致することを確かめる（完了条件）。
- **mapshaper**: 版を固定した devDependency として追加する。
- **手順書**: `docs/DEPLOYMENT_R2.md` の近くに `docs/ADMIN_BOUNDARIES.md` を追加し、ダウンロードの URL、`MLIT_N03_DIR` の作り方、再生成の手順を書く。

## テスト

| 受入条件 | 検証方法 |
| --- | --- |
| 失敗の隔離 | `observe`（lookup）が例外を投げても、`onLocationUpdate` が呼ばれ、路線の表示が続く。`parseAdminBoundaryFile` が失敗しても、県表示なしで起動する |
| 1 スマホのカードに県名を表示 | `tests/ui/home-status-card.test.ts`: `area` があれば `areaText` に県名が入る。null なら空。`applyHomeAreaRow` で、行が hidden → 表示 → hidden と切り替わる |
| 2 グラスに県名を表示し、既存の項目を保つ | `tests/even-g2/even-g2-adapter.test.ts`: ページ定義が 5 コンテナで、`zOrderIndex` が一意、`isEventCapture` が 1 つ、`area` の座標が正しい（作成時と再構築時）。`area` の文字列が送られ、footer の文字列は変わらない。県名から範囲外に変わったときは、`area` に `''` が送られる。シミュレータでのスクリーンショット確認（手動） |
| 3 10 秒間の県境越え表示 | `PrefectureTracker` のテスト: A→B で `isCrossing` が true になり、10 秒後の snapshot では false になる。初回の確定と範囲外からの確定では設定されない。表示中にさらに C へ確定したら、期限が更新される。`formatAreaText` のテスト。AppController のテスト: 期限を迎えたら描画が要求される（フェイクタイマー） |
| 4 ばたつかない | `PrefectureTracker` のテスト: 判定結果が A,B,A,B… の列では切り替わらない。B,B,C の列では C が 1 回目から数え直される。表示値と同じ判定で回数が 0 に戻る |
| 5 空欄になる場合 | 未確定では空。範囲外が 3 回続いたら空。AppController の結合テストで、県 A×3 → 県 B×3 → 10 秒の無測位 → 範囲外×3 の列を流し、表示が A → →B → B → 空と変わることを確かめる。手動では、県境確認用のデモで確かめる |
| 6 表示を保持する場合 | 確定した後に、精度の悪い測位だけ、または `unmatched` だけが続いても、表示値が変わらない（tracker の単体テスト）。測位が来ない、精度が悪い（200 m を超える、NaN、Infinity）、`unmatched` だけ、のどの場合も表示値が変わらない。時刻と座標が同じ重複した測位は数えない。時刻が戻った測位は数える |
| 7 外部へ送らない | `rawFormattedText` に県名が無い。県表示のためだけの描画で、`console.log` の HUD 出力が増えない。テレメトリの sink に書かれた `text-area` の操作イベントに県名が無い（成功、失敗、ストールのいずれでも）。`createEstimationTelemetryEvent` の出力に県名も `area` も無い。県名を含む例外で `area` の更新を失敗させても（reject、同期の throw、ストールの後の遅延失敗の 3 通り）、診断イベント、`getBridgeDiagnostics().operation.lastError`、`console.warn` の引数、`captureRuntimeError` のどこにも県名が渡らない |
| 8 出典 | README と `index.html` に出典の文言があることを、テストで固定する（文字列の存在の確認） |
| 9 互換 | データセットのスキーマとローダーに変更が無いこと（差分で確認）。既存のテストがすべて通る。手動で、新しいビルドが公開中の v1.6.0 データセット（`latest.json`）を読み込んで動くことを確かめる |
| 10 | `pnpm test && pnpm lint && pnpm build` |
| 境界データ | `tests/area/prefecture-boundaries.test.ts`: コミット済みの JSON について、13 都県がそろう、`source` がある、既知の地点を正しく判定する（13 都県それぞれの範囲内の地点と、県境付近の駅）、0.05° の格子で重なりが 0、範囲の外は `outside` になる |
| 入力の重複 | AppController のテスト: 再検出・ロック・解除で `onLocationUpdate` を再実行しても、tracker の回数が増えない。プロバイダを切り替えるとリセットされる。`stop` → `start` で引き継がない |

## リスク

- **県境付近で測位誤差が相関する場合**: 連続する測位の誤差は相関する。精度 150〜200 m の測位が県境から 200 m 以内で続くと、誤った県が確定し、`→県名` の通知まで出ることがある。町田や相模原のように、線路が県境と並走する区間で起きやすい。
  - 実際に乗って頻発するようなら、次のどちらかを別 Issue で検討する。
    - 精度のしきい値を下げる。
    - 誤差円の端でも同じ県であることを、確定の条件に加える。
- **時計**: 県境越え表示の期限は単調時計で測るので、端末の時計の変更には影響されない。測位の `timestampMs` は、重複の除外にしか使わない。
- **ブラウザ単体での測位精度**: `BrowserLocationProvider` は `enableHighAccuracy: false` なので、Even App を使わない動作確認では、精度が 200 m を超えて県が確定しないことがある。受入条件の定義どおりの挙動として扱う。
- **実機のフォント**: シミュレータと実機でフォントの描画が違い、県表示が折り返したり、字形が欠けたりするおそれがある。リリース前に、実機で確認する。

## 範囲外

- 市区町村の表示。H3 タイルごとの行政区域データで、`AdministrativeAreaLookup` を差し替えて実現する想定。
- 乗車履歴への記録。
- データセットの変更と再公開。
- Page 2 の実装。
- DR 中の推定位置による判定。将来は、路線上の推定位置を緯度経度に戻して、同じ `lookup` に通す。
- footer の既存の逸脱の修正。測位状態の位置が距離の桁で動くこと、x=0 が安全領域の外であること。
  - footer の行の区画は、今回「左 0〜392 = 距離と測位状態（既存の文字列）／右 392〜552 = 県表示」と決める。
  - 測位状態を専用のコンテナに分けるときは、この区画の中（例: 距離 24〜232、測位状態 232〜392）で行う。別 Issue の候補にする。

## 検討した代替案

| 論点 | 案 | 不採用の理由 |
| --- | --- | --- |
| 判定方式 | 路線上の位置に県を付与する（ETL） | 路線の取り違えがそのまま誤表示になる。データセットの変更と再公開、スキーマ互換の対応が要る。#90 と衝突する |
| 判定方式 | オンラインの逆ジオコーディング | 完全オフラインの方針と、受入条件 7 に反する |
| 配布方式 | 鉄道データセットと一緒に R2 で配布する | 再公開までは動かない。スキーマのバージョンを完全一致で照合するので、互換性の問題が出る |
| 配布方式 | 動的 import | 読み込み中は、最初の測位を判定できない。数え漏らしを避けるには待ち行列が要り、状態が増える |
| 許容誤差 | 50 m（gzip 後 115 KB） | 線路上の誤判定が、20 m のときの約 2 倍（約 2.7 km 分）になる |
| グラスでの表示 | footer の文字列に連結する（中央、または末尾） | 左揃えで連結するので、県名の有無や距離の桁によって、項目の位置が動く |
| 外部への記録 | `text-area` の操作を、診断テレメトリ、Sentry のパンくず、console から外す | 中身（県名）は別の対策で載らない。タイミングだけなら、同意済みの診断にすでに含まれる区間 ID より粗い。除外すべき経路が多く、得られるものに見合わない（「グラス」の節の「操作の記録」） |
| グラスでの表示 | 方向表示と入れ替える / 10 秒間だけ表示する / Page 2 に置く | 主要な情報が消える / 受入条件 2 に反する / 受入条件 2 に反し、スコープ外 |
