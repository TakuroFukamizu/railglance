"""Select whole N02-23 lines intersecting the 17 target prefectures (Shapely 2)."""
import argparse
import json
from collections import defaultdict
from pathlib import Path

from shapely import STRtree
from shapely.geometry import shape

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("n02", type=Path)
parser.add_argument("n03", type=Path, help="directory with N03-20260101_NN.geojson per prefecture")
args = parser.parse_args()


def features(path):
    return json.loads(path.read_text(encoding="utf-8"))["features"]


boundaries = STRtree([
    shape(feature["geometry"])
    for code in [*range(8, 15), *range(21, 31)]
    for feature in features(args.n03 / f"N03-20260101_{code:02}.geojson")
])
jr = {area + "旅客鉄道" for area in ("北海道", "東日本", "東海", "西日本", "四国", "九州")}
lines = defaultdict(set)
for layer in ("Station", "RailroadSection"):
    records = features(args.n02 / f"N02-23_{layer}.geojson")
    indices, _ = boundaries.query([shape(f["geometry"]) for f in records], predicate="intersects")
    for index in set(indices):
        props = records[index]["properties"]
        operator = props["N02_004"]
        lines["JR" if operator in jr else operator].add(props["N02_003"])

print(json.dumps({key: sorted(names) for key, names in sorted(lines.items())}, ensure_ascii=False, indent=2))
