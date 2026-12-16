# 関東・東海・関西を通る路線の収録範囲

対象は関東1都6県、東海4県（岐阜・静岡・愛知・三重）、関西2府4県（滋賀・京都・大阪・兵庫・奈良・和歌山）。駅または線路が都府県の行政区域に交差する旅客路線について、全国の同一路線の駅と線形を抽出する。従来の配信範囲も併せて抽出する。

基準時点は国土数値情報の鉄道データ N02-23。選定単位は事業者と路線名（N02_004、N02_003）で、JR旅客6社の同名線は会社境界を越えてまとめる。私鉄、地下鉄、路面電車、新幹線も同じ方法で抽出する。関東156路線、東海76路線、関西129路線が該当し、地域間の重複を除くと351路線になる。2025年開業の大阪メトロ中央線・夢洲駅など、N02-23 以後の開業・廃止・移管を反映するには原典を更新する。[夢洲駅開業のお知らせ](https://subway.osakametro.co.jp/news/news/subway/20250119_yumeshima_start.php)・[対象路線一覧](../data/coverage/n02-23-regional-lines.json)

## 抽出結果の再現

国土交通省「国土数値情報（鉄道データ、行政区域データ）」を加工して作成。N02-23 全国版を展開し、N03 の対象17都府県の GeoJSON を同じフォルダーに用意する。路線一覧の再計算時に Python 3 と Shapely 2 が必要になる。[鉄道 N02-23](https://nlftp.mlit.go.jp/ksj/gml/datalist/KsjTmplt-N02-2023.html)・[行政区域 N03](https://nlftp.mlit.go.jp/ksj/gml/datalist/KsjTmplt-N03-2026.html)

```sh
python3 scripts/generate-regional-lines.py "$MLIT_N02_DIR" /path/to/N03 > /tmp/regional-lines.json
diff data/coverage/n02-23-regional-lines.json /tmp/regional-lines.json
```

## 生成後の検証

```sh
pnpm build:data
pnpm verify:data
pnpm deploy:r2:dry-run
```

`MLIT_N02_DIR` と `DATASET_VERSION` は[配信手順](DEPLOYMENT_R2.md)に従って指定する。検証では H3 タイルの駅間区間を読み戻し、351路線の全5,972駅コードが区間の端点として現れることを確認する。同一路線内の同一駅グループ（N02_005g）を介して接続を検査する。画面や manifest の路線数は分岐で分割した経路や従来のデータも含む。

- 東海道線は東京から熱海・金谷・大垣・垂井・米原・京都・大阪を順に経て神戸までたどる。
- 中央線は神田〜代々木、新宿〜甲府〜岡谷〜みどり湖〜塩尻〜木曽福島〜名古屋、岡谷〜辰野〜塩尻を個別に確認する。東京〜神田は東北線、代々木〜新宿は山手線でも確認する。[政府統計 JR路線別分類表](https://www.e-stat.go.jp/stat-search/file-download?fileKind=2&statInfId=000004760035)
- 信越線は高崎〜横川、篠ノ井〜長野、直江津〜新潟の3区間として検査する。[JR東日本の路線図](https://www.jreast.co.jp/map/)
- 三岐鉄道は三岐朝明信号場で線名が変わるため、近鉄連絡線・三岐線の線形を旅客の駅間単位で結び、近鉄富田〜大矢知〜西藤原を検査する。[三岐鉄道路線図](https://sangirail.co.jp/kouhou/benri/route/)

複数の元線形をまたぐ一部の駅間は、[補正表](../data/corrections/n02-23-section-paths.json)で通過する線形と頂点を指定する。各組は元線形の緯度・経度を百万分の一度の整数にした配列の SHA-256 先頭16桁、開始頂点、終了頂点を表す。ETL は線形の一致、継ぎ目の座標、両端の駅ホームを照合する。

この検証の対象は N02-23 の駅収録と駅間の接続。端末の GPS による列車・路線判定や全区間での実走結果は別途確認する。
