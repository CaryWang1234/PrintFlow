"""
Parse HMSindex.html → hms_codes.json
HMSCode structure:
  {
    "hms_code": "0300-0100-0001-0003",
    "description": "热床温控异常，加热器过温。",
    "synonyms": ["0300-0100-0001-0003"],
    "printers": ["A1", "A1 Mini", "H2C", "H2D", "H2D Pro", "H2S", "P1P", "P1S", "P2S", "X1", "X1C", "X1E"],
    "wiki_url": "/zh/x1/troubleshooting/hmscode/0300_0100_0001_0003"
  }
"""
import json
import re
from html.parser import HTMLParser
from pathlib import Path


class HMSParser(HTMLParser):
    def __init__(self):
        super().__init__()
        self._blocks: list[dict] = []
        self._current: dict | None = None
        self._in_strong = False
        self._in_small = False
        self._in_a = False
        self._text_buffer = ""
        self._a_href = ""

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]):
        attrs_dict = dict(attrs)
        if tag == "blockquote":
            self._current = {}
        elif tag == "strong":
            self._in_strong = True
        elif tag == "small":
            self._in_small = True
        elif tag == "a":
            self._in_a = True
            self._a_href = attrs_dict.get("href", "")

    def handle_endtag(self, tag: str):
        if tag == "blockquote":
            if self._current:
                self._blocks.append(self._current)
            self._current = None
        elif tag == "strong":
            self._in_strong = False
        elif tag == "small":
            self._in_small = False
        elif tag == "a":
            self._in_a = False

    def handle_data(self, data: str):
        if self._current is None:
            return
        text = data.strip()
        if not text:
            return

        if self._in_strong:
            result = _parse_strong(text)
            if result:
                self._current["hms_code"] = result[0]
                self._current["description"] = result[1]
        elif self._in_small:
            self._current["synonyms"] = _parse_synonyms(text)
        elif self._in_a:
            self._current["printers"] = _parse_printers(text)
            self._current["wiki_url"] = self._a_href


def _parse_strong(text: str) -> tuple[str, str] | None:
    """Parse 'HMS_0300-0100-0001-0003: 热床温控异常，加热器过温。'"""
    m = re.match(r"HMS_([0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}):\s*(.+)", text)
    if m:
        return m.group(1), m.group(2).strip()
    return None


def _parse_synonyms(text: str) -> list[str]:
    """Parse '0300-0100-0001-0003, 0300-0100-0001-0005'"""
    return [s.strip() for s in text.split(",") if s.strip()]


def _parse_printers(text: str) -> list[str]:
    """Parse 'A1 / A1 Mini / H2C / H2D / H2D Pro / ...'"""
    return [p.strip() for p in text.split("/") if p.strip()]


def _merge_blocks(blocks: list[dict]) -> list[dict]:
    """Merge duplicate HMS codes (same code appears for different printer groups)."""
    merged: dict[str, dict] = {}
    for b in blocks:
        code = b.get("hms_code", "")
        if not code:
            continue
        if code not in merged:
            merged[code] = b
        else:
            existing = merged[code]
            if b.get("printers"):
                existing.setdefault("printers", [])
                for p in b["printers"]:
                    if p not in existing["printers"]:
                        existing["printers"].append(p)
            if b.get("synonyms"):
                existing.setdefault("synonyms", [])
                for s in b["synonyms"]:
                    if s not in existing["synonyms"]:
                        existing["synonyms"].append(s)
    return list(merged.values())


def _sort_blocks(blocks: list[dict]) -> list[dict]:
    """Sort by HMS code."""
    return sorted(blocks, key=lambda b: b.get("hms_code", ""))


def main():
    src = Path(__file__).parent / "HMSindex.html"
    dst = Path(__file__).parent / "hms_codes.json"

    html = src.read_text(encoding="utf-8")

    parser = HMSParser()
    parser.feed(html)

    blocks = parser._blocks
    print(f"Parsed {len(blocks)} raw blocks")

    merged = _merge_blocks(blocks)
    print(f"Merged to {len(merged)} unique HMS codes")

    sorted_blocks = _sort_blocks(merged)

    dst.write_text(
        json.dumps(sorted_blocks, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    print(f"Written to {dst}")

    # Print a sample
    if sorted_blocks:
        print(f"\nSample entry:")
        print(json.dumps(sorted_blocks[0], ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()