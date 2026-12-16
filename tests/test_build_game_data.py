from __future__ import annotations

import json
import re
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "tools"))

import build_game_data as bfd  # noqa: E402

HEADER = "英文名稱,中文名稱,冠軍,藍冠\n"


MAP_HEADER = "順序,英文名稱,中文名稱,官方簡體\n"


def write_csv(tmp_path: Path, body: str, bom: bool = True, name: str = "fish.csv", header: str = HEADER) -> Path:
    path = tmp_path / name
    path.write_text(("\ufeff" if bom else "") + header + body, encoding="utf-8")
    return path


def write_map_csv(tmp_path: Path, body: str) -> Path:
    return write_csv(tmp_path, body, name="maps.csv", header=MAP_HEADER)


def run_main(tmp_path: Path, fish: Path, maps: Path) -> tuple[int, Path, Path]:
    fish_out, map_out = tmp_path / "FishData.html", tmp_path / "MapData.html"
    code = bfd.main(["--fish-csv", str(fish), "--fish-out", str(fish_out), "--map-csv", str(maps), "--map-out", str(map_out)])
    return code, fish_out, map_out


@pytest.mark.parametrize(
    ("text", "grams"),
    [("100kg", 100_000), ("2.5kg", 2_500), ("270g", 270), (" 8 KG ", 8_000), ("0.5kg", 500)],
)
def test_parse_weight(text: str, grams: int) -> None:
    assert bfd.parse_weight(text) == grams


@pytest.mark.parametrize("text", ["", "100", "kg", "1,5kg", "abc g"])
def test_parse_weight_rejects_garbage(text: str) -> None:
    with pytest.raises(bfd.GameDataError):
        bfd.parse_weight(text)


def test_read_fish_csv_handles_bom_and_whitespace(tmp_path: Path) -> None:
    path = write_csv(tmp_path, "Albino Catfish ,白化鯰魚,100kg,200kg\nAsian Smelt,亞洲胡瓜魚,270g,320g\n")
    fishes = bfd.read_fish_csv(path)
    assert fishes == [
        bfd.Fish(en="Albino Catfish", zh="白化鯰魚", trophy_g=100_000, super_g=200_000),
        bfd.Fish(en="Asian Smelt", zh="亞洲胡瓜魚", trophy_g=270, super_g=320),
    ]


def test_read_fish_csv_without_bom(tmp_path: Path) -> None:
    assert len(bfd.read_fish_csv(write_csv(tmp_path, "Asp,赤梢魚,8kg,13kg\n", bom=False))) == 1


def test_read_fish_csv_reports_line_of_bad_weight(tmp_path: Path) -> None:
    path = write_csv(tmp_path, "Asp,赤梢魚,8kg,13kg\nZander,梭鱸魚,8 kilos,12kg\n")
    with pytest.raises(bfd.GameDataError, match=r"fish\.csv:3 \(Zander\)"):
        bfd.read_fish_csv(path)


def test_read_fish_csv_rejects_duplicate_english_names(tmp_path: Path) -> None:
    path = write_csv(tmp_path, "Asp,赤梢魚,8kg,13kg\nAsp,赤梢魚,8kg,13kg\n")
    with pytest.raises(bfd.GameDataError, match="duplicate English name 'Asp'"):
        bfd.read_fish_csv(path)


def test_read_fish_csv_rejects_trophy_not_below_super(tmp_path: Path) -> None:
    with pytest.raises(bfd.GameDataError, match="not below super"):
        bfd.read_fish_csv(write_csv(tmp_path, "Asp,赤梢魚,13kg,13kg\n"))


def test_read_fish_csv_rejects_missing_columns(tmp_path: Path) -> None:
    path = tmp_path / "fish.csv"
    path.write_text("英文名稱,中文名稱\nAsp,赤梢魚\n", encoding="utf-8")
    with pytest.raises(bfd.GameDataError, match="missing columns"):
        bfd.read_fish_csv(path)


def test_duplicate_zh_names() -> None:
    fishes = [
        bfd.Fish("Common Minnow", "湖鱥", 100, 160),
        bfd.Fish("Lake Minnow", "湖鱥", 100, 160),
        bfd.Fish("Asp", "赤梢魚", 8000, 13000),
    ]
    assert bfd.duplicate_zh_names(fishes) == {"湖鱥": ["Common Minnow", "Lake Minnow"]}


def test_render_fish_data_is_a_script_defining_fish_info() -> None:
    html = bfd.render_fish_data([bfd.Fish("Zander", "梭鱸魚", 8000, 12000), bfd.Fish("asp", "赤梢魚", 8000, 13000)], "x.csv")
    assert html.startswith("<script>\n") and html.endswith("</script>\n")
    table = json.loads(re.search(r"const FISH_INFO = (\{.*\});", html, re.S).group(1))
    assert table == {"asp": {"zh": "赤梢魚", "t": 8000, "s": 13000}, "Zander": {"zh": "梭鱸魚", "t": 8000, "s": 12000}}
    assert list(table) == ["asp", "Zander"]  # case-insensitive alphabetical, stable diffs


def test_read_fish_csv_rejects_duplicates_differing_only_in_case(tmp_path: Path) -> None:
    path = write_csv(tmp_path, "Black Sea trout,隆頭鱒,14kg,20kg\nBlack Sea Trout,隆頭鱒,14kg,20kg\n")
    with pytest.raises(bfd.GameDataError, match="duplicate English name 'Black Sea Trout'"):
        bfd.read_fish_csv(path)


def test_read_map_csv_sorts_by_order_column(tmp_path: Path) -> None:
    path = write_map_csv(tmp_path, "2,Elk Lake,埃爾克湖,埃尔克湖\n1,Mosquito Lake,克馬羚諾也湖,克马羚诺也湖\n10,Norwegian Sea,挪威海,挪威海\n")
    assert bfd.read_map_csv(path) == [
        bfd.GameMap(1, "Mosquito Lake", "克馬羚諾也湖"),
        bfd.GameMap(2, "Elk Lake", "埃爾克湖"),
        bfd.GameMap(10, "Norwegian Sea", "挪威海"),
    ]


def test_read_map_csv_rejects_duplicate_order(tmp_path: Path) -> None:
    path = write_map_csv(tmp_path, "1,Mosquito Lake,a,a\n1,Elk Lake,b,b\n")
    with pytest.raises(bfd.GameDataError, match=r"maps\.csv:3 \(Elk Lake\): 順序 1 already used on line 2"):
        bfd.read_map_csv(path)


def test_read_map_csv_rejects_non_integer_order(tmp_path: Path) -> None:
    with pytest.raises(bfd.GameDataError, match="must be an integer"):
        bfd.read_map_csv(write_map_csv(tmp_path, "first,Mosquito Lake,a,a\n"))


def test_read_map_csv_rejects_duplicate_english_name(tmp_path: Path) -> None:
    with pytest.raises(bfd.GameDataError, match="duplicate English name"):
        bfd.read_map_csv(write_map_csv(tmp_path, "1,Copper lake,a,a\n2,Copper Lake,b,b\n"))


def test_render_map_data_keeps_order() -> None:
    html = bfd.render_map_data([bfd.GameMap(1, "Mosquito Lake", "克馬羚諾也湖"), bfd.GameMap(2, "Elk Lake", "埃爾克湖")], "m.csv")
    table = json.loads(re.search(r"const MAP_INFO = (\[.*\]);", html, re.S).group(1))
    assert table == [{"en": "Mosquito Lake", "zh": "克馬羚諾也湖"}, {"en": "Elk Lake", "zh": "埃爾克湖"}]


def test_main_writes_both_outputs_and_warns_on_shared_zh(tmp_path: Path, caplog: pytest.LogCaptureFixture) -> None:
    fish = write_csv(tmp_path, "Common Minnow,湖鱥,100g,160g\nLake Minnow,湖鱥,100g,160g\n")
    maps = write_map_csv(tmp_path, "1,Mosquito Lake,克馬羚諾也湖,克马羚诺也湖\n")
    code, fish_out, map_out = run_main(tmp_path, fish, maps)
    assert code == 0
    assert "const FISH_INFO" in fish_out.read_text(encoding="utf-8")
    assert "const MAP_INFO" in map_out.read_text(encoding="utf-8")
    assert "湖鱥 is shared by: Common Minnow, Lake Minnow" in caplog.text


def test_main_writes_nothing_if_either_csv_is_bad(tmp_path: Path) -> None:
    fish = write_csv(tmp_path, "Asp,赤梢魚,8kg,13kg\n")
    maps = write_map_csv(tmp_path, "x,Mosquito Lake,a,a\n")
    code, fish_out, map_out = run_main(tmp_path, fish, maps)
    assert code == 1
    assert not fish_out.exists() and not map_out.exists()


def test_main_returns_error_code_on_bad_fish_csv(tmp_path: Path) -> None:
    fish = write_csv(tmp_path, "Asp,赤梢魚,oops,13kg\n")
    maps = write_map_csv(tmp_path, "1,Mosquito Lake,a,a\n")
    code, fish_out, _ = run_main(tmp_path, fish, maps)
    assert code == 1
    assert not fish_out.exists()


def test_repository_csvs_are_valid() -> None:
    """The real CSVs in the repo must always build."""
    assert len(bfd.read_fish_csv(bfd.DEFAULT_FISH_CSV)) >= 250
    assert len(bfd.read_map_csv(bfd.DEFAULT_MAP_CSV)) >= 18
