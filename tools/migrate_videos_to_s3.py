#!/usr/bin/env python3
"""Migra medios de Atenis desde Cloudinary a S3.

Por defecto solo hace una simulación (dry-run): lee un export JSON de
Firebase o la RTDB, encuentra URLs de Cloudinary y escribe el mapa de
migración sin subir ni modificar nada.

Uso típico:
  python3 tools/migrate_videos_to_s3.py --catalog-json export.json \
      --bucket NOMBRE_BUCKET --public-base-url https://d123.cloudfront.net

  FIREBASE_ID_TOKEN=... python3 tools/migrate_videos_to_s3.py \
      --bucket NOMBRE_BUCKET --public-base-url https://d123.cloudfront.net \
      --upload --apply-firebase

--upload sube los archivos a S3 con boto3 (credenciales AWS del entorno).
--apply-firebase actualiza las URLs en la RTDB; requiere FIREBASE_ID_TOKEN
de un usuario con permiso de escritura. Sin esas banderas no toca nada.
"""
import argparse
import hashlib
import json
import os
import re
import sys
import tempfile
import urllib.parse
import urllib.request

MEDIA_KEYS = {"videoUrl", "coverUrl", "coverUrlOrig", "backdropUrl", "thumbnail", "audioUrl", "posterUrl"}
CLOUDINARY_RE = re.compile(r"^https://res\.cloudinary\.com/", re.I)
DEFAULT_DB_URL = "https://clack-koder-default-rtdb.firebaseio.com"


def load_json_url(url, token=None):
    req = urllib.request.Request(url, headers={"Accept": "application/json"})
    if token:
        req.add_header("Authorization", f"Bearer {token}")
    with urllib.request.urlopen(req, timeout=60) as resp:
        return json.loads(resp.read().decode("utf-8"))


def load_catalog(args):
    if args.catalog_json:
        with open(args.catalog_json, encoding="utf-8") as fh:
            data = json.load(fh)
        # Acepta export completo {catalog:..., miniDramas:...} o un solo nodo.
        if isinstance(data, dict) and ("catalog" in data or "miniDramas" in data):
            return {k: data.get(k) or {} for k in ("catalog", "miniDramas")}
        return {"catalog": data or {}, "miniDramas": {}}
    token = os.environ.get("FIREBASE_ID_TOKEN") or None
    out = {}
    for node in ("catalog", "miniDramas"):
        url = f"{args.db_url.rstrip('/')}/{node}.json"
        if token:
            url += f"?auth={urllib.parse.quote(token)}"
        out[node] = load_json_url(url) or {}
    return out


def walk(node, path=""):
    if isinstance(node, dict):
        for key, value in node.items():
            yield from walk(value, f"{path}/{key}" if path else key)
            if key in MEDIA_KEYS and isinstance(value, str) and CLOUDINARY_RE.match(value):
                yield path, key, value
    elif isinstance(node, list):
        for idx, value in enumerate(node):
            yield from walk(value, f"{path}/{idx}")


def find_media(catalog):
    found = []
    for root, data in catalog.items():
        for path, key, url in walk(data):
            found.append({"firebasePath": f"{root}/{path}/{key}" if path else f"{root}/{key}", "key": key, "sourceUrl": url})
    return found


def s3_key_for(url, key_name):
    parsed = urllib.parse.urlparse(url)
    name = os.path.basename(parsed.path) or "media"
    name = re.sub(r"[^A-Za-z0-9._-]+", "-", name).strip("-") or "media"
    digest = hashlib.sha256(url.encode("utf-8")).hexdigest()[:16]
    prefix = "videos" if key_name in {"videoUrl", "audioUrl"} else "images"
    return f"{prefix}/migrated/{digest}-{name}"


def download(url, dest):
    req = urllib.request.Request(url, headers={"User-Agent": "AtenisMigration/1.0"})
    with urllib.request.urlopen(req, timeout=300) as resp, open(dest, "wb") as fh:
        while True:
            chunk = resp.read(1024 * 1024)
            if not chunk:
                break
            fh.write(chunk)


def upload_to_s3(bucket, key, file_path, content_type):
    import boto3  # Import tardío: el dry-run no necesita boto3.

    boto3.client("s3").upload_file(file_path, bucket, key, ExtraArgs={"ContentType": content_type})


def patch_firebase(db_url, firebase_path, value, token):
    url = f"{db_url.rstrip('/')}/{firebase_path}.json?auth={urllib.parse.quote(token)}"
    req = urllib.request.Request(url, data=json.dumps(value).encode("utf-8"), method="PUT",
                                 headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=60) as resp:
        resp.read()


def guess_content_type(url, key_name):
    path = urllib.parse.urlparse(url).path.lower()
    if path.endswith(".mp4"):
        return "video/mp4"
    if path.endswith(".webm"):
        return "video/webm"
    if path.endswith((".mov", ".qt")):
        return "video/quicktime"
    if path.endswith(".png"):
        return "image/png"
    if path.endswith(".webp"):
        return "image/webp"
    if path.endswith((".jpg", ".jpeg")):
        return "image/jpeg"
    return "video/mp4" if key_name == "videoUrl" else "application/octet-stream"


def main():
    parser = argparse.ArgumentParser(description="Migra medios de Cloudinary a S3 (dry-run por defecto).")
    parser.add_argument("--catalog-json", help="Export JSON de Firebase (opcional; si falta lee la RTDB)")
    parser.add_argument("--db-url", default=DEFAULT_DB_URL)
    parser.add_argument("--bucket", required=True, help="Bucket S3 destino")
    parser.add_argument("--public-base-url", required=True, help="Base pública CloudFront, ej. https://d123.cloudfront.net")
    parser.add_argument("--out", default="aws-migration-map.json", help="Archivo del mapa de migración")
    parser.add_argument("--upload", action="store_true", help="Sube realmente a S3")
    parser.add_argument("--apply-firebase", action="store_true", help="Actualiza las URLs en Firebase (requiere --upload y FIREBASE_ID_TOKEN)")
    args = parser.parse_args()

    if args.apply_firebase and not args.upload:
        parser.error("--apply-firebase requiere --upload")
    token = os.environ.get("FIREBASE_ID_TOKEN")
    if args.apply_firebase and not token:
        parser.error("--apply-firebase requiere FIREBASE_ID_TOKEN en el entorno")

    catalog = load_catalog(args)
    media = find_media(catalog)
    base = args.public_base_url.rstrip("/")
    mapping = []
    for item in media:
        key = s3_key_for(item["sourceUrl"], item["key"])
        entry = {**item, "s3Key": key, "targetUrl": f"{base}/{key}", "uploaded": False, "firebaseUpdated": False}
        if args.upload:
            with tempfile.NamedTemporaryFile(delete=False) as tmp:
                tmp_path = tmp.name
            try:
                download(item["sourceUrl"], tmp_path)
                upload_to_s3(args.bucket, key, tmp_path, guess_content_type(item["sourceUrl"], item["key"]))
                entry["uploaded"] = True
            finally:
                if os.path.exists(tmp_path):
                    os.unlink(tmp_path)
            if args.apply_firebase:
                patch_firebase(args.db_url, item["firebasePath"], entry["targetUrl"], token)
                entry["firebaseUpdated"] = True
        mapping.append(entry)

    with open(args.out, "w", encoding="utf-8") as fh:
        json.dump({"count": len(mapping), "items": mapping}, fh, ensure_ascii=False, indent=2)
    mode = "subida real" if args.upload else "dry-run"
    print(f"{mode}: {len(mapping)} medios de Cloudinary encontrados. Mapa en {args.out}")
    if not args.upload:
        print("Nada se subió ni se modificó. Revisa el mapa antes de usar --upload.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
