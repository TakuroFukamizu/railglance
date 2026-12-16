"""Audit released-format H3 tiles against every station of every selected N02-23 line."""
import argparse
import json
import os
from collections import defaultdict, deque
from pathlib import Path


def read(path):
    return json.loads(path.read_text(encoding="utf-8"))


def reachable(graph, start, end=None, blocked=()):
    """Return a shortest path, or all reachable vertices if end is omitted."""
    parents = {start: None}
    queue = deque([start])
    while queue:
        node = queue.popleft()
        if node == end:
            path = []
            while node is not None:
                path.append(node)
                node = parents[node]
            return path[::-1]
        for neighbor in sorted(graph[node]):
            if neighbor not in parents and neighbor not in blocked:
                parents[neighbor] = node
                queue.append(neighbor)
    return set(parents) if end is None else []


def passenger_line(key):
    # The two formal Sangi lines meet at a signal station. One passenger
    # segment straddles the boundary and belongs to the shared passenger graph.
    if key == ("三岐鉄道", "近鉄連絡線"):
        return ("三岐鉄道", "三岐線")
    return key


def audit(n02, dataset):
    roster = read(Path(__file__).resolve().parents[1] / "data/coverage/n02-23-regional-lines.json")
    targets = {(operator, line) for operator, lines in roster.items() for line in lines}
    jr = {area + "旅客鉄道" for area in ("北海道", "東日本", "東海", "西日本", "四国", "九州")}
    source = {}
    names = defaultdict(dict)
    station_file = n02 / "N02-23_Station.geojson"
    if not station_file.is_file():
        station_file = n02 / "UTF-8" / station_file.name
    for feature in read(station_file)["features"]:
        props = feature["properties"]
        operator = props["N02_004"]
        key = ("JR" if operator in jr else operator, props["N02_003"])
        if key in targets:
            code, group = props["N02_005c"], props["N02_005g"]
            source[code] = (key, group)
            names[passenger_line(key)][group] = props["N02_005"]
    missing_lines = targets - {key for key, _ in source.values()}
    if missing_lines:
        raise ValueError(f"No source stations for {sorted(missing_lines)}")

    if len(targets) != 351 or len(source) != 5972:
        raise ValueError(f"Incomplete N02-23 input: {len(targets)} lines, {len(source)} station codes")

    graphs = defaultdict(lambda: defaultdict(set))
    seen = set()
    for tile_file in sorted((dataset / "h3/6").glob("*.json")):
        tile = read(tile_file)
        codes = {s["id"]: s.get("mlitStationCode") for s in tile["stations"]}
        for segment in tile["segments"]:
            a, b = (codes[segment[field]] for field in ("fromStationId", "toStationId"))
            if a not in source and b not in source:
                continue
            key_a, u = source[a]
            key_b, v = source[b]
            if passenger_line(key_a) != passenger_line(key_b):
                raise ValueError(f"Unexpected inter-line segment {a}–{b}")
            seen.update([a, b])
            graph = graphs[passenger_line(key_a)]
            graph[u].add(v)
            graph[v].add(u)
    missing_codes = source.keys() - seen
    if missing_codes:
        raise ValueError(f"Missing segment endpoints for {len(missing_codes)} N02 codes: {sorted(missing_codes)}")

    for key, graph in graphs.items():
        remaining = set(graph)
        components = []
        while remaining:
            component = reachable(graph, next(iter(remaining)))
            components.append({names[key][group] for group in component})
            remaining -= component
        if key == ("JR", "信越線"):
            ends = [{"高崎", "横川"}, {"篠ノ井", "長野"}, {"直江津", "新潟"}]
            if len(components) != 3 or any(sum(pair <= c for pair in ends) != 1 for c in components):
                raise ValueError(f"Unexpected Shinetsu components: {components}")
        elif len(components) != 1:
            raise ValueError(f"{key} split into {len(components)} components")

    # N02 assigns Tokyo–Kanda to the Tohoku line. Check principal routes
    # independently so a detour over the other branch cannot satisfy a test.
    for key, stops, excluded in [
        (("JR", "東海道線"), "東京 品川 川崎 横浜 小田原 熱海 静岡 金谷 浜松 豊橋 名古屋 大垣 垂井 関ヶ原 米原 京都 新大阪 大阪 尼崎 三ノ宮 神戸", ""),
        (("JR", "東北線"), "東京 神田", ""),
        (("JR", "中央線"), "神田 御茶ノ水 代々木", ""),
        (("JR", "山手線"), "代々木 新宿", ""),
        (("JR", "中央線"), "新宿 高尾 甲府 岡谷 みどり湖 塩尻 木曽福島 中津川 美乃坂本 名古屋", "辰野"),
        (("JR", "中央線"), "岡谷 辰野 信濃川島 小野 塩尻", "みどり湖"),
        (("JR", "東海道線"), "大垣 荒尾 美濃赤坂", ""),
        (("JR", "京葉線"), "市川塩浜 西船橋 南船橋", ""),
        (("JR", "鶴見線"), "鶴見 安善 大川", ""),
        (("JR", "関西線"), "名古屋 亀山 加茂 奈良 天王寺 JR難波", ""),
        (("JR", "高山線"), "岐阜 高山 猪谷 富山", ""),
        (("JR", "山陽線"), "神戸 姫路 岡山 広島 下関 門司", ""),
        (("JR", "山陽線"), "兵庫 和田岬", ""),
        (("JR", "紀勢線"), "亀山 多気 新宮 紀伊田辺 和歌山 和歌山市", ""),
        (("三岐鉄道", "三岐線"), "近鉄富田 大矢知 西藤原", ""),
    ]:
        by_name = {name: group for group, name in names[key].items()}
        points = [by_name[name] for name in stops.split()]
        visited = {by_name[name] for name in excluded.split()}
        for i, (a, b) in enumerate(zip(points, points[1:])):
            path = reachable(graphs[key], a, b, visited | set(points[i + 2:]))
            if not path:
                raise ValueError(f"{key}: no through path from {names[key][a]} to {names[key][b]}")
            visited.update(path[:-1])
    print(f"Verified {len(targets)} N02-23 lines and {len(seen)} distinct station codes in {dataset}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--n02", default=os.environ.get("MLIT_N02_DIR"), type=Path)
    parser.add_argument("--dataset", type=Path)
    args = parser.parse_args()
    if not args.n02 or (not args.dataset and not os.environ.get("DATASET_VERSION")):
        parser.error("provide --n02/MLIT_N02_DIR and --dataset/DATASET_VERSION")
    audit(args.n02, args.dataset or Path("dist/railway-dataset") / ("v" + os.environ["DATASET_VERSION"]))
