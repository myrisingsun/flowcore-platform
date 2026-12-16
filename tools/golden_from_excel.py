#!/usr/bin/env python3
"""Пересчёт Excel-модели (Прил. 1) через LibreOffice headless и выгрузка эталонного кейса в JSON.

Исходный xlsx только читается (в git не коммитится, docs/reference в .gitignore):
скрипт копирует его во временный каталог, подставляет входные параметры кейса,
пересчитывает через `soffice --headless --convert-to xlsx` и читает значения.

Пример:
    python tools/golden_from_excel.py --input case_in.json --case case_04_x --output out.json
где case_in.json = {"portfolio_params": {"G01": 16, ...}, "object_params": {"P01": 3, ...}}.
Затем сверить out.json с ожиданиями и только после ревью положить в docs/tests/golden.
Зависимость: openpyxl (есть в backend).
"""

import argparse
import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[1]
REFERENCE_DIR = REPO_ROOT / "docs" / "reference"
MODEL_GLOB = "Прил_1_Модель_расчёта_*.xlsx"

SHEET_PARAMS = "Параметры"
SHEET_CALC = "Расчёт"
SHEET_DRIVERS = "Драйверы"
SHEET_BU = "Свод по БЮ"

OBJECT_COLUMN = "E"  # «Объект 1» на листе «Параметры»
FIRST_CALC_ROW = 8
LAST_CALC_ROW = 226


def find_soffice() -> str:
    for name in ("soffice", "libreoffice"):
        path = shutil.which(name)
        if path:
            return path
    mac = Path("/Applications/LibreOffice.app/Contents/MacOS/soffice")
    if mac.exists():
        return str(mac)
    sys.exit(
        "LibreOffice не найден. Установите его (например, `brew install --cask libreoffice` "
        "или `apt install libreoffice-calc`) и повторите запуск."
    )


def find_model(explicit: str | None) -> Path:
    if explicit:
        path = Path(explicit)
    else:
        found = sorted(REFERENCE_DIR.glob(MODEL_GLOB))
        if not found:
            sys.exit(f"Excel-модель не найдена: {REFERENCE_DIR}/{MODEL_GLOB}")
        path = found[0]
    if not path.exists():
        sys.exit(f"Файл модели не найден: {path}")
    return path


def _row_of(ws: Any, column: str, code: str, first: int, last: int) -> int:
    for row in range(first, last + 1):
        if ws[f"{column}{row}"].value == code:
            return row
    raise KeyError(f"код {code} не найден на листе {ws.title}")


def fill_inputs(model: Path, target: Path, case_in: dict[str, Any]) -> None:
    """Копия модели с подставленными G01–G09, P01–P26, K, F1–F5; статус объекта — «Новый»."""
    import openpyxl

    wb = openpyxl.load_workbook(model)
    ws = wb[SHEET_PARAMS]
    for code, value in case_in["portfolio_params"].items():
        ws[f"D{_row_of(ws, 'A', code, 8, 16)}"] = value
    ws[f"{OBJECT_COLUMN}{_row_of(ws, 'A', 'ST', 17, 25)}"] = "Новый"
    for code, value in case_in["object_params"].items():
        ws[f"{OBJECT_COLUMN}{_row_of(ws, 'A', code, 19, 52)}"] = value
    wb.save(target)


def recalc(soffice: str, source: Path, out_dir: Path) -> Path:
    result = subprocess.run(  # noqa: S603
        [
            soffice,
            "--headless",
            "--calc",
            "--convert-to",
            "xlsx",
            "--outdir",
            str(out_dir),
            str(source),
        ],
        capture_output=True,
        text=True,
        timeout=300,
        check=False,
    )
    converted = out_dir / source.name
    if result.returncode != 0 or not converted.exists():
        sys.exit(f"LibreOffice не смог пересчитать модель: {result.stderr.strip()}")
    return converted


def _num(value: Any) -> Any:
    return 0 if value in (None, "") else value


def read_expected(recalculated: Path) -> dict[str, Any]:
    import openpyxl

    wb = openpyxl.load_workbook(recalculated, data_only=True)

    drivers: dict[str, Any] = {}
    ws = wb[SHEET_DRIVERS]
    for row in range(1, ws.max_row + 1):
        code = ws[f"A{row}"].value
        if isinstance(code, str) and code.startswith("D") and code[1:].isdigit():
            drivers[code] = {"S0": _num(ws[f"E{row}"].value), "S1": _num(ws[f"F{row}"].value)}

    positions: list[dict[str, Any]] = []
    ws = wb[SHEET_CALC]
    for row in range(FIRST_CALC_ROW, LAST_CALC_ROW + 1):
        n = ws[f"A{row}"].value
        if not isinstance(n, int | float):
            continue
        positions.append(
            {
                "n": int(n),
                "key": ws[f"G{row}"].value,
                "calc_type": ws[f"K{row}"].value,
                "driver": ws[f"L{row}"].value or None,
                "norm_applied": ws[f"P{row}"].value if ws[f"P{row}"].value != "" else None,
                "norm_status": ws[f"Q{row}"].value,
                "base_min": ws[f"R{row}"].value,
                "fact": ws[f"J{row}"].value,
                "driver_s0": ws[f"S{row}"].value if ws[f"S{row}"].value != "" else None,
                "driver_s1": ws[f"T{row}"].value if ws[f"T{row}"].value != "" else None,
                "fte_s0": ws[f"U{row}"].value,
                "fte_s1": ws[f"V{row}"].value,
                "units_s0": ws[f"W{row}"].value,
                "units_s1": ws[f"X{row}"].value,
                "delta_units": ws[f"Y{row}"].value,
                "delta_fte": ws[f"Z{row}"].value,
            }
        )

    by_bu: dict[str, Any] = {}
    ws = wb[SHEET_BU]
    for row in range(8, 16):
        name = ws[f"A{row}"].value
        if name:
            by_bu[name] = {
                "fact": ws[f"C{row}"].value,
                "units_s0": ws[f"D{row}"].value,
                "units_s1": ws[f"E{row}"].value,
                "delta_units": ws[f"F{row}"].value,
                "delta_fte": ws[f"I{row}"].value,
            }
    return {"drivers": drivers, "by_business_unit": by_bu, "positions": positions}


def main() -> None:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawTextHelpFormatter
    )
    parser.add_argument("--input", required=True, help="JSON: portfolio_params + object_params")
    parser.add_argument("--case", required=True, help="Имя кейса, например case_04_name")
    parser.add_argument("--description", default="")
    parser.add_argument("--model", help="Путь к xlsx-модели (по умолчанию docs/reference)")
    parser.add_argument("--output", required=True, help="Куда записать JSON кейса")
    args = parser.parse_args()

    soffice = find_soffice()
    model = find_model(args.model)
    case_in = json.loads(Path(args.input).read_text(encoding="utf-8"))

    with tempfile.TemporaryDirectory() as tmp:
        tmp_dir = Path(tmp)
        src_dir, out_dir = tmp_dir / "src", tmp_dir / "out"
        src_dir.mkdir()
        out_dir.mkdir()
        filled = src_dir / "model.xlsx"
        fill_inputs(model, filled, case_in)
        expected = read_expected(recalc(soffice, filled, out_dir))

    case = {
        "case": args.case,
        "description": args.description,
        "mode": "calibration (S0 = base driver values; S1 = S0 + new object contribution)",
        "portfolio_params": case_in["portfolio_params"],
        "object_params": case_in["object_params"],
        "expected": expected,
        "tolerance": {"fte": 1e-06, "units": 0},
    }
    Path(args.output).write_text(json.dumps(case, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"Кейс {args.case}: {len(expected['positions'])} должностей -> {args.output}")


if __name__ == "__main__":
    main()
