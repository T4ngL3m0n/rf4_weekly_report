"""Build the web app's data includes from the two user-maintained CSVs.

- rf4_冠_重量_中英.csv -> apps_script/FishData.html (FISH_INFO: Chinese name + trophy weights)
- rf4_地圖_中英.csv    -> apps_script/MapData.html  (MAP_INFO: in-game map order + Chinese name)

The web app is plain Apps Script HTML, so the tables are embedded as JS constants
instead of being read at runtime. Re-run after editing either CSV, then paste the
regenerated .html files into the Apps Script project. Nothing is written unless
both CSVs are valid.

Usage:
    /home/dake/venv/bin/python3 tools/build_game_data.py
"""

from __future__ import annotations

import argparse
import csv
import json
import logging
import re
import sys
from dataclasses import dataclass
from pathlib import Path

logger = logging.getLogger(__name__)

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_FISH_CSV = ROOT / "rf4_冠_重量_中英.csv"
DEFAULT_FISH_OUT = ROOT / "apps_script" / "FishData.html"
DEFAULT_MAP_CSV = ROOT / "rf4_地圖_中英.csv"
DEFAULT_MAP_OUT = ROOT / "apps_script" / "MapData.html"

COL_ORDER = "順序"
COL_EN = "英文名稱"
COL_ZH = "中文名稱"
COL_TROPHY = "冠軍"
COL_SUPER = "藍冠"

_WEIGHT_RE = re.compile(r"^\s*([\d.]+)\s*(kg|g)\s*$", re.IGNORECASE)


class GameDataError(ValueError):
    """A CSV cannot be turned into a data table."""


@dataclass(frozen=True)
class Fish:
    en: str
    zh: str
    trophy_g: int
    super_g: int


@dataclass(frozen=True)
class GameMap:
    order: int
    en: str
    zh: str


def parse_weight(text: str) -> int:
    """'100kg' -> 100000, '2.5kg' -> 2500, '270g' -> 270."""
    m = _WEIGHT_RE.match(text)
    if not m:
        raise GameDataError(f"unrecognised weight {text!r} (expected e.g. '8kg' or '270g')")
    value = float(m.group(1))
    return round(value * 1000) if m.group(2).lower() == "kg" else round(value)


def _read_rows(path: Path, required: set[str]) -> list[tuple[int, dict[str, str]]]:
    """(line number, row) pairs with values stripped; checks the header."""
    # utf-8-sig: the CSVs are saved from Excel with a BOM.
    with path.open(encoding="utf-8-sig", newline="") as f:
        reader = csv.DictReader(f)
        missing = required - set(reader.fieldnames or [])
        if missing:
            raise GameDataError(f"{path.name}: missing columns {sorted(missing)}")
        return [
            (line_no, {k: (v or "").strip() for k, v in row.items() if k is not None})
            for line_no, row in enumerate(reader, start=2)
        ]


def _check_english_name(path: Path, line_no: int, en: str, seen: dict[str, int]) -> None:
    """Names are matched case-insensitively on the page, so duplicates are too."""
    if not en:
        raise GameDataError(f"{path.name}:{line_no}: empty English name")
    key = en.lower()
    if key in seen:
        raise GameDataError(f"{path.name}:{line_no}: duplicate English name {en!r} (first on line {seen[key]})")
    seen[key] = line_no


def read_fish_csv(path: Path) -> list[Fish]:
    """Parse and validate the fish CSV; raises GameDataError with the offending line number."""
    fishes: list[Fish] = []
    seen: dict[str, int] = {}
    for line_no, row in _read_rows(path, {COL_EN, COL_ZH, COL_TROPHY, COL_SUPER}):
        en = row[COL_EN]
        _check_english_name(path, line_no, en, seen)
        try:
            trophy_g = parse_weight(row[COL_TROPHY])
            super_g = parse_weight(row[COL_SUPER])
        except GameDataError as e:
            raise GameDataError(f"{path.name}:{line_no} ({en}): {e}") from e
        if trophy_g >= super_g:
            raise GameDataError(f"{path.name}:{line_no} ({en}): trophy {trophy_g} g is not below super trophy {super_g} g")
        fishes.append(Fish(en=en, zh=row[COL_ZH], trophy_g=trophy_g, super_g=super_g))
    return fishes


def read_map_csv(path: Path) -> list[GameMap]:
    """Parse and validate the map CSV; returns maps sorted by their 順序 column."""
    maps: list[GameMap] = []
    seen: dict[str, int] = {}
    orders: dict[int, int] = {}
    for line_no, row in _read_rows(path, {COL_ORDER, COL_EN, COL_ZH}):
        en = row[COL_EN]
        _check_english_name(path, line_no, en, seen)
        try:
            order = int(row[COL_ORDER])
        except ValueError as e:
            raise GameDataError(f"{path.name}:{line_no} ({en}): {COL_ORDER} must be an integer, got {row[COL_ORDER]!r}") from e
        if order in orders:
            raise GameDataError(f"{path.name}:{line_no} ({en}): {COL_ORDER} {order} already used on line {orders[order]}")
        orders[order] = line_no
        maps.append(GameMap(order=order, en=en, zh=row[COL_ZH]))
    return sorted(maps, key=lambda m: m.order)


def duplicate_zh_names(fishes: list[Fish]) -> dict[str, list[str]]:
    """Chinese names shared by more than one fish (allowed, but worth a warning)."""
    by_zh: dict[str, list[str]] = {}
    for fish in fishes:
        if fish.zh:
            by_zh.setdefault(fish.zh, []).append(fish.en)
    return {zh: ens for zh, ens in by_zh.items() if len(ens) > 1}


def _script(source_name: str, comment: str, const: str, body: str) -> str:
    return (
        "<script>\n"
        f"// Generated by tools/build_game_data.py from {source_name}. Do not edit by hand.\n"
        f"// {comment}\n"
        f"const {const} = {body};\n"
        "</script>\n"
    )


def render_fish_data(fishes: list[Fish], source_name: str) -> str:
    """Apps Script HTML include defining FISH_INFO keyed by the English name used on the records page."""
    # One entry per line keeps diffs readable when the CSV changes.
    lines = [
        f"  {json.dumps(f.en, ensure_ascii=False)}: "
        f"{json.dumps({'zh': f.zh, 't': f.trophy_g, 's': f.super_g}, ensure_ascii=False)}"
        for f in sorted(fishes, key=lambda f: f.en.lower())
    ]
    return _script(
        source_name,
        "{English name: {zh: Chinese name, t: trophy grams, s: super (blue) trophy grams}}",
        "FISH_INFO",
        "{\n" + ",\n".join(lines) + "\n}",
    )


def render_map_data(maps: list[GameMap], source_name: str) -> str:
    """Apps Script HTML include defining MAP_INFO in in-game order."""
    lines = [f"  {json.dumps({'en': m.en, 'zh': m.zh}, ensure_ascii=False)}" for m in maps]
    return _script(source_name, "[{en, zh}] in in-game map order", "MAP_INFO", "[\n" + ",\n".join(lines) + "\n]")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--fish-csv", type=Path, default=DEFAULT_FISH_CSV)
    parser.add_argument("--fish-out", type=Path, default=DEFAULT_FISH_OUT)
    parser.add_argument("--map-csv", type=Path, default=DEFAULT_MAP_CSV)
    parser.add_argument("--map-out", type=Path, default=DEFAULT_MAP_OUT)
    args = parser.parse_args(argv)

    try:
        fishes = read_fish_csv(args.fish_csv)
        maps = read_map_csv(args.map_csv)
    except (OSError, GameDataError):
        logger.exception("Failed to read the CSVs; nothing written")
        return 1

    for zh, ens in duplicate_zh_names(fishes).items():
        logger.warning("Chinese name %s is shared by: %s", zh, ", ".join(ens))

    args.fish_out.write_text(render_fish_data(fishes, args.fish_csv.name), encoding="utf-8")
    args.map_out.write_text(render_map_data(maps, args.map_csv.name), encoding="utf-8")
    logger.info("Wrote %d fish to %s and %d maps to %s", len(fishes), args.fish_out, len(maps), args.map_out)
    return 0


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    sys.exit(main())
