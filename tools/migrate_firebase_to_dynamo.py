#!/usr/bin/env python3
"""Migra el catálogo de Firebase RTDB a DynamoDB (Atenis fase 2).

Uso:
  python3 tools/migrate_firebase_to_dynamo.py            # dry-run: solo cuenta
  python3 tools/migrate_firebase_to_dynamo.py --apply    # escribe en DynamoDB

Requiere: CATALOG_TABLE (nombre de la tabla) y credenciales AWS en el entorno
para --apply. Sin --apply no toca nada.
"""
import argparse
import json
import os
import sys
import urllib.request

RTDB = "https://clack-koder-default-rtdb.firebaseio.com"


def fetch(node):
    for _ in range(3):
        try:
            with urllib.request.urlopen(f"{RTDB}/{node}.json", timeout=30) as r:
                return json.load(r) or {}
        except Exception:
            continue
    return {}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--apply", action="store_true", help="escribir en DynamoDB")
    args = ap.parse_args()

    catalog = fetch("catalog")
    legacy = fetch("miniDramas")
    items = {}
    for node in (legacy, catalog):
        for key, value in node.items():
            if isinstance(value, dict):
                value.setdefault("id", key)
                items[key] = value
    print(f"Catálogo: {len(items)} títulos")
    for key, value in items.items():
        print(" -", key, value.get("spanishTitle") or value.get("title"))

    if not args.apply:
        print("Dry-run: nada escrito. Usa --apply para migrar.")
        return

    table_name = os.environ.get("CATALOG_TABLE")
    if not table_name:
        sys.exit("Falta CATALOG_TABLE en el entorno")
    import boto3

    table = boto3.resource("dynamodb").Table(table_name)
    for key, value in items.items():
        table.put_item(Item={"id": key, "data": json.loads(json.dumps(value))})
    print(f"Migrados {len(items)} títulos a {table_name}")


if __name__ == "__main__":
    main()
