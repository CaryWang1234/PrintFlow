"""
XplorePrint - G-code Parser
FRC Team 11019 Xplore

Parses sliced G-code files to extract:
  - Estimated print time (from slicer comments or calculated)
  - Material usage (grams)
  - Layer count
  - Bounding box dimensions (X, Y, Z)
  - Filament length (mm)

Supports:
  - .gcode (plain text)
  - .gcode.3mf (Bambu Studio / OrcaSlicer ZIP archive)
  - Bambu Studio / OrcaSlicer / PrusaSlicer / Cura / Simplify3D headers
"""

import re
import math
import logging
import zipfile
import os as _os
import tempfile
from dataclasses import dataclass, field

logger = logging.getLogger(__name__)

FILAMENT_DIAMETER = 1.75
FILAMENT_CROSS_SECTION = math.pi * (FILAMENT_DIAMETER / 2) ** 2

MATERIAL_DENSITY = {
    "PLA": 1.24,
    "ABS": 1.04,
    "ASA": 1.07,
    "PETG": 1.27,
    "TPU": 1.22,
    "PC": 1.20,
    "PA": 1.14,
    "PA-CF": 1.25,
    "PAHT-CF": 1.25,
    "PET-CF": 1.30,
    "PLA-CF": 1.30,
    "PVA": 1.23,
    "HIPS": 1.04,
    "PP": 0.90,
    "PCTG": 1.23,
    "PEI": 1.27,
    "PPS": 1.34,
    "PPS-CF": 1.40,
    "PEEK": 1.32,
    "PEKK": 1.30,
    "ULTEM": 1.27,
}

MATERIAL_ALIASES = {
    "pla basic": "PLA",
    "pla matte": "PLA",
    "pla silk": "PLA",
    "pla metal": "PLA",
    "pla marble": "PLA",
    "pla wood": "PLA",
    "pla glow": "PLA",
    "pla tough": "PLA",
    "pla-cf": "PLA-CF",
    "pla cf": "PLA-CF",
    "petg basic": "PETG",
    "petg-cf": "PET-CF",
    "petg cf": "PET-CF",
    "abs": "ABS",
    "asa": "ASA",
    "tpu": "TPU",
    "tpu 95a": "TPU",
    "pc": "PC",
    "pa": "PA",
    "pa-cf": "PA-CF",
    "pa cf": "PA-CF",
    "pa6-cf": "PA-CF",
    "pa6-gf": "PA-CF",
    "paht-cf": "PAHT-CF",
    "pva": "PVA",
    "hips": "HIPS",
    "pp": "PP",
    "pctg": "PCTG",
    "pei": "PEI",
    "pps": "PPS",
    "pps-cf": "PPS-CF",
    "peek": "PEEK",
    "pekk": "PEKK",
    "ultem": "ULTEM",
}


@dataclass
class GcodeAnalysis:
    file_name: str = ""
    estimated_time_minutes: float = 0.0
    slicer_time_minutes: float = 0.0
    filament_length_mm: float = 0.0
    material_grams: float = 0.0
    layer_count: int = 0
    bounding_box: dict = field(default_factory=lambda: {
        "x_min": 0.0, "x_max": 0.0,
        "y_min": 0.0, "y_max": 0.0,
        "z_min": 0.0, "z_max": 0.0,
    })
    total_lines: int = 0
    print_lines: int = 0
    material: str = "PLA"
    density: float = 1.24

    def to_dict(self) -> dict:
        return {
            "file_name": self.file_name,
            "estimated_time_minutes": round(self.estimated_time_minutes, 1),
            "slicer_time_minutes": round(self.slicer_time_minutes, 1),
            "filament_length_mm": round(self.filament_length_mm, 1),
            "material_grams": round(self.material_grams, 2),
            "layer_count": self.layer_count,
            "bounding_box": {k: round(v, 2) for k, v in self.bounding_box.items()},
            "total_lines": self.total_lines,
            "print_lines": self.print_lines,
            "material": self.material,
        }


def _is_3mf_archive(file_path: str) -> bool:
    """Check if file is a .gcode.3mf ZIP archive."""
    if not file_path.lower().endswith(".gcode.3mf"):
        return False
    try:
        with open(file_path, "rb") as f:
            header = f.read(4)
        return header[:2] == b"PK"
    except Exception:
        return False


def _extract_gcode_from_3mf(file_path: str) -> tuple[str, str]:
    """Extract G-code text from a .gcode.3mf ZIP archive.

    Returns:
        (gcode_text, original_filename) - the G-code content and the display filename
    """
    original_name = _os.path.basename(file_path)
    try:
        with zipfile.ZipFile(file_path, "r") as z:
            gcode_files = sorted(
                [f for f in z.namelist() if f.endswith(".gcode")],
                key=lambda x: (x.count("/"), len(x)),
            )
            if not gcode_files:
                raise ValueError("No .gcode file found in 3MF archive")

            gcode_path = gcode_files[0]
            if len(gcode_files) > 1:
                gcode_path = gcode_files[0]
                logger.debug(f"Multiple .gcode files in 3MF, using: {gcode_path}")

            raw = z.read(gcode_path)
            gcode_text = raw.decode("utf-8", errors="replace")
            logger.info(f"Extracted {gcode_path} ({len(gcode_text)} bytes) from {original_name}")
            return gcode_text, original_name
    except Exception as e:
        logger.error(f"Failed to extract G-code from 3MF {file_path}: {e}")
        raise


def _parse_bambu_header(gcode_text: str) -> dict:
    """Parse Bambu Studio / OrcaSlicer header comments for accurate metadata.

    Returns dict with keys:
        slicer_time_minutes, filament_length_mm, filament_weight_g,
        layer_count, density, material_names, filament_volume_cm3
    """
    result = {}

    time_match = re.search(
        r";\s*total estimated time\s*[=:]\s*(\d+)\s*[mM]\s*(\d*)\s*[sS]",
        gcode_text,
    )
    if not time_match:
        time_match = re.search(
            r";\s*model printing time\s*[=:]\s*(\d+)\s*[mM]\s*(\d*)\s*[sS].*?total estimated time\s*[=:]\s*(\d+)\s*[mM]\s*(\d*)\s*[sS]",
            gcode_text,
        )
        if time_match:
            result["slicer_time_minutes"] = (
                int(time_match.group(3)) + int(time_match.group(4) or 0) / 60.0
            )
    else:
        result["slicer_time_minutes"] = (
            int(time_match.group(1)) + int(time_match.group(2) or 0) / 60.0
        )

    length_match = re.search(
        r";\s*total filament length\s*\[mm\]\s*:\s*([\d.]+)",
        gcode_text,
    )
    if length_match:
        result["filament_length_mm"] = float(length_match.group(1))

    weight_match = re.search(
        r";\s*total filament weight\s*\[g\]\s*:\s*([\d.]+)",
        gcode_text,
    )
    if weight_match:
        result["filament_weight_g"] = float(weight_match.group(1))

    volume_match = re.search(
        r";\s*total filament volume\s*\[cm\^?3\]\s*:\s*([\d.]+)",
        gcode_text,
    )
    if volume_match:
        result["filament_volume_cm3"] = float(volume_match.group(1))

    layer_match = re.search(
        r";\s*total layer number\s*:\s*(\d+)",
        gcode_text,
    )
    if layer_match:
        result["layer_count"] = int(layer_match.group(1))

    density_match = re.search(
        r";\s*filament_density\s*:\s*([\d.]+)",
        gcode_text,
    )
    if density_match:
        raw_density = density_match.group(1)
        densities = re.findall(r"[\d.]+", raw_density)
        if densities:
            result["density"] = float(densities[0])

    material_match = re.search(
        r";\s*filament_type\s*:\s*([^\n\r]+)",
        gcode_text,
    )
    if material_match:
        materials = [m.strip() for m in material_match.group(1).split(";") if m.strip()]
        if materials:
            result["material_names"] = materials

    return result


def _detect_material(file_path: str, header: dict) -> str:
    """Detect material type from filename or header metadata.

    Priority:
        1. Header filament_type
        2. Filename keywords
        3. Default PLA
    """
    if "material_names" in header and header["material_names"]:
        name = header["material_names"][0].lower()
        for alias, standard in MATERIAL_ALIASES.items():
            if alias in name:
                return standard
        return header["material_names"][0].upper()

    filename = _os.path.basename(file_path).lower()
    for alias, standard in sorted(MATERIAL_ALIASES.items(), key=lambda x: -len(x[0])):
        if alias in filename:
            return standard

    return "PLA"


def _extract_slicer_time(gcode_text: str) -> float:
    """Extract estimated print time from slicer comments in G-code header.

    Supports:
      - Bambu Studio / OrcaSlicer: ; total estimated time: Xm Ys
      - Bambu Studio: ; model printing time: Xm Ys; total estimated time: Xm Ys
      - PrusaSlicer / SuperSlicer: ; estimated printing time = Xh Ym Zs
      - Cura: ;TIME:X
      - Simplify3D: ;   Build time: X hours Y minutes
    """
    patterns = [
        (r";\s*total estimated time\s*[=:]\s*(\d+)\s*[mM]\s*(\d*)\s*[sS]", 2),
        (r";\s*estimated printing time\s*[=:(]\s*(\d+)\s*[mM]\s*(\d*)\s*[sS]", 2),
        (r";\s*estimated printing time\s*[=:(]\s*(\d+)\s*[hH]\s*(\d+)\s*[mM]\s*(\d*)\s*[sS]", 3),
        (r";TIME:(\d+)", 1),
        (r";\s*Build time:\s*(\d+)\s*hours?\s*(\d+)\s*minutes", 2),
        (r";\s*print time:\s*(\d+)\s*minutes", 1),
        (r";\s*total estimated time:\s*(\d+)\s*minutes", 1),
    ]

    for pattern, group_count in patterns:
        m = re.search(pattern, gcode_text, re.IGNORECASE)
        if m:
            groups = m.groups()
            if group_count == 2:
                minutes = int(groups[0]) + int(groups[1] or 0) / 60.0
                return minutes
            elif group_count == 3:
                minutes = int(groups[0]) * 60 + int(groups[1]) + int(groups[2] or 0) / 60.0
                return minutes
            elif group_count == 1:
                return float(groups[0])

    return 0.0


def _estimate_time_from_extrusion(
    total_e: float,
    total_move_time: float,
    slicer_time: float,
) -> float:
    if slicer_time > 0:
        return slicer_time
    if total_move_time > 0:
        return max(1.0, total_move_time / 60.0)
    if total_e > 0:
        return max(1.0, total_e / 100.0)
    return 0.0


def parse_gcode_file(file_path: str, material: str = "PLA") -> GcodeAnalysis:
    """Parse a G-code file and extract print metrics.

    Supports .gcode (plain text) and .gcode.3mf (Bambu Studio ZIP archive).

    Args:
        file_path: Path to the .gcode or .gcode.3mf file
        material: Material type hint for density lookup (default "PLA")
                  Auto-detected from header/filename for Bambu files.

    Returns:
        GcodeAnalysis with parsed metrics
    """
    from gcodeparser import parse_gcode_lines

    is_3mf = _is_3mf_archive(file_path)
    if is_3mf:
        gcode_text, display_name = _extract_gcode_from_3mf(file_path)
    else:
        display_name = _os.path.basename(file_path)
        try:
            with open(file_path, "r", encoding="utf-8", errors="replace") as f:
                gcode_text = f.read()
        except Exception as e:
            logger.error(f"Failed to read G-code file {file_path}: {e}")
            return GcodeAnalysis(file_name=display_name)

    analysis = GcodeAnalysis(file_name=display_name)
    analysis.total_lines = len(gcode_text.splitlines())

    header = _parse_bambu_header(gcode_text)

    if not material or material == "PLA":
        material = _detect_material(file_path, header)
    analysis.material = material

    density = header.get("density", MATERIAL_DENSITY.get(material.upper(), 1.24))
    analysis.density = density

    if "filament_weight_g" in header:
        analysis.material_grams = header["filament_weight_g"]
    if "filament_length_mm" in header:
        analysis.filament_length_mm = header["filament_length_mm"]
    if "layer_count" in header:
        analysis.layer_count = header["layer_count"]
    analysis.slicer_time_minutes = header.get(
        "slicer_time_minutes", _extract_slicer_time(gcode_text)
    )

    total_e = 0.0
    current_e = 0.0
    current_x = 0.0
    current_y = 0.0
    current_z = 0.0
    x_min, x_max = float("inf"), float("-inf")
    y_min, y_max = float("inf"), float("-inf")
    z_min, z_max = float("inf"), float("-inf")
    z_values = set()
    print_line_count = 0
    total_move_time = 0.0
    last_f = 6000.0
    relative_e = False
    line_index = 0
    last_error_line = 0

    try:
        for line in parse_gcode_lines(gcode_text, include_comments=False):
            line_index += 1
            try:
                cmd = line.command
                params = line.params

                if cmd[0] == "M":
                    if cmd[1] == 82:
                        relative_e = False
                    elif cmd[1] == 83:
                        relative_e = True

                if cmd[0] == "G" and cmd[1] in (0, 1, 2, 3):
                    print_line_count += 1

                    x = params.get("X")
                    y = params.get("Y")
                    z = params.get("Z")
                    e = params.get("E")
                    f = params.get("F", last_f)

                    if f is not None and f > 0:
                        last_f = f

                    if x is not None:
                        x = float(x)
                        x_min = min(x_min, x)
                        x_max = max(x_max, x)
                    if y is not None:
                        y = float(y)
                        y_min = min(y_min, y)
                        y_max = max(y_max, y)
                    if z is not None:
                        z = float(z)
                        z_min = min(z_min, z)
                        z_max = max(z_max, z)
                        z_values.add(round(z, 3))

                    if e is not None:
                        e = float(e)
                        if relative_e:
                            if cmd[1] in (0, 1):
                                total_e += e
                        else:
                            delta_e = max(0, e - current_e)
                            if cmd[1] in (0, 1):
                                total_e += delta_e
                        current_e = e

                    if f and f > 0:
                        dx = (float(x) - current_x) if x is not None else 0
                        dy = (float(y) - current_y) if y is not None else 0
                        dz = (float(z) - current_z) if z is not None else 0
                        travel_len = math.sqrt(dx**2 + dy**2 + dz**2)
                        total_move_time += (travel_len / f) * 60

                    if x is not None:
                        current_x = float(x)
                    if y is not None:
                        current_y = float(y)
                    if z is not None:
                        current_z = float(z)
            except Exception:
                last_error_line = line_index

    except Exception as e:
        logger.warning(f"G-code parsing interrupted at line {line_index}: {e}")

    if last_error_line:
        logger.warning(f"G-code had per-line errors, last at line {last_error_line}")

    if not analysis.filament_length_mm:
        analysis.filament_length_mm = total_e
    if not analysis.layer_count:
        analysis.layer_count = len(z_values) if z_values else 0
    analysis.print_lines = print_line_count

    if not analysis.material_grams:
        analysis.material_grams = total_e * (FILAMENT_CROSS_SECTION / 1000) * density

    if x_min != float("inf"):
        analysis.bounding_box = {
            "x_min": x_min, "x_max": x_max,
            "y_min": y_min, "y_max": y_max,
            "z_min": z_min, "z_max": z_max,
        }

    if not analysis.slicer_time_minutes:
        analysis.slicer_time_minutes = _extract_slicer_time(gcode_text)
    analysis.estimated_time_minutes = _estimate_time_from_extrusion(
        total_e, total_move_time, analysis.slicer_time_minutes
    )

    logger.info(
        f"G-code parsed: {analysis.file_name} | "
        f"{analysis.estimated_time_minutes:.1f}min | "
        f"{analysis.material_grams:.2f}g | "
        f"{analysis.layer_count} layers | "
        f"material={analysis.material}"
    )

    return analysis


def quick_analyze(file_path: str, material: str = "PLA") -> dict:
    """Quick analysis returning a dict, suitable for API responses."""
    analysis = parse_gcode_file(file_path, material)
    return analysis.to_dict()