"""Write the contract models to schemas/*.schema.json. Run after changing contracts.py."""

import json
from pathlib import Path

from yovahti.contracts import CONTRACTS

SCHEMAS_DIR = Path(__file__).resolve().parents[3] / "schemas"


def render(name: str) -> str:
    schema = CONTRACTS[name].model_json_schema()
    schema["$id"] = f"https://github.com/Psybernetic7/y-vahti/schemas/{name}.schema.json"
    return json.dumps(schema, indent=2, ensure_ascii=False) + "\n"


def main() -> None:
    for name in CONTRACTS:
        path = SCHEMAS_DIR / f"{name}.schema.json"
        path.write_text(render(name), encoding="utf-8")
        print(f"wrote {path.relative_to(SCHEMAS_DIR.parent)}")


if __name__ == "__main__":
    main()
