"""Prepare schema 3 and bounded upload packs from official Library downloads.

Does not download, import, publish, or execute corpus contents. Python stdlib only.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import zipfile


def normalize(path, folder_id, expected_folder_path=None):
    inventory = json.loads(Path(path).read_text())
    assert inventory["root"]["verified"] is True
    assert inventory["root"]["native_metadata"]["id"] == folder_id
    folder_path = inventory["root"]["native_metadata"]["path"]
    assert folder_path.startswith("/") and "\\" not in folder_path
    assert folder_path == "/" or all(p and p not in (".", "..") for p in folder_path[1:].split("/"))
    assert not expected_folder_path or folder_path == expected_folder_path
    assert inventory["traversal"]["complete"] is True and not inventory["errors"]
    files = []
    for source in inventory["files"]:
        relative = source["relative_path"]
        assert relative and not relative.startswith("/") and "\\" not in relative
        assert all(p and p not in (".", "..") for p in relative.split("/"))
        assert source["kind"] == "file" and source["classification"] == "ordinary_library_file"
        assert source["library_path"] == folder_path.rstrip("/") + "/" + relative
        assert isinstance(source["size_bytes"], int) and 0 <= source["size_bytes"] <= 256 * 1024 * 1024
        assert source["library_file_id"] and source["file_id"]
        files.append(dict(libraryId=source["library_file_id"], path=relative,
                          transportId=source["file_id"], revision=source["version_id"],
                          bytes=source["size_bytes"], modifiedAt=source["modified_at"], mime=source["mime_type"]))
    assert len({f["libraryId"] for f in files}) == len(files)
    assert len({f["path"] for f in files}) == len(files)
    files = [f for f in files if "/" in f["path"] or not f["path"].lower().endswith(".zip")]
    return dict(schema_version=3, folder=dict(id=folder_id, path=folder_path), complete=True,
                files=sorted(files, key=lambda f: f["libraryId"]))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("inventory")
    parser.add_argument("output")
    parser.add_argument("--files", help="Verified download mirror relative to the configured library folder")
    parser.add_argument("--after", help="Fresh complete inventory after downloads")
    parser.add_argument("--missing", help="JSON from the corpus status tool: only pack its missing page")
    args = parser.parse_args()
    folder_id = os.environ.get("CAHIER_CORPUS_FOLDER_ID", "")
    if not re.fullmatch(r"[a-f0-9]{32}", folder_id):
        parser.error("CAHIER_CORPUS_FOLDER_ID doit contenir l'identifiant du dossier Library.")
    folder_path = os.environ.get("CAHIER_CORPUS_FOLDER_PATH", "").strip()
    before = normalize(args.inventory, folder_id, folder_path)
    output = Path(args.output); output.mkdir(parents=True, exist_ok=True)
    def save(name, value):
        (output / name).write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n")
    save("manifest.json", before)
    if not args.files:
        print(json.dumps(dict(files=len(before["files"]), bytes=sum(f["bytes"] for f in before["files"]))))
        return
    assert args.after, "A fresh after-inventory is required"
    after = normalize(args.after, folder_id, folder_path)
    assert before == after, "SOURCE_CHANGED_REINVENTORY_REQUIRED"
    selected = before["files"]
    if args.missing:
        status = json.loads(Path(args.missing).read_text())
        missing = {f["libraryId"] for f in status["missing"]}
        selected = [f for f in selected if f["libraryId"] in missing]
        assert len(selected) == len(missing)
    base = Path(args.files).resolve()
    groups, batch, batch_bytes, singles = [], [], 0, []
    for f in selected:
        original = base / f["path"]
        assert original.is_file() and not original.is_symlink()
        assert original.resolve().is_relative_to(base)
        digest = hashlib.sha256()
        size = 0
        with original.open("rb") as source:
            while block := source.read(1024 * 1024):
                size += len(block); digest.update(block)
        assert size == f["bytes"], "FILE_SIZE_MISMATCH"
        item = dict(libraryId=f["libraryId"], metadataAfter=f, sha256=digest.hexdigest(), localPath=str(original))
        if size > 7 * 1024 * 1024:
            singles.append(item); continue
        if len(batch) >= 100 or batch_bytes + size > 7 * 1024 * 1024:
            groups.append(batch); batch, batch_bytes = [], 0
        batch.append(item); batch_bytes += size
    if batch:
        groups.append(batch)
    packs = []
    for index, group in enumerate(groups):
        target = output / f"pack-{index:04d}.zip"
        with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as archive:
            archive.writestr("manifest.json", json.dumps(dict(files=[{k:v for k,v in f.items() if k != "localPath"} for f in group])))
            for f in group:
                archive.write(f["localPath"], "files/" + f["libraryId"])
        assert target.stat().st_size <= 8 * 1024 * 1024
        packs.append(dict(path=str(target.resolve()), files=len(group), sha256=hashlib.sha256(target.read_bytes()).hexdigest()))
    save("transfer.json", dict(packs=packs, singleFiles=singles, sourceFiles=len(selected)))
    print(json.dumps(dict(packs=len(packs), singleFiles=len(singles), files=len(selected))))


if __name__ == "__main__":
    main()
