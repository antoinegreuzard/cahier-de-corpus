"""Prepare schema 3 and bounded upload packs from official Library downloads.

Does not download, import, publish, or execute corpus contents. Python stdlib only.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import tempfile
import zipfile


def require(condition, message):
    if not condition:
        raise ValueError(message)


def normalize(path, folder_id, expected_folder_path=None):
    inventory = json.loads(Path(path).read_text())
    require(inventory["root"]["verified"] is True, "INVENTORY_ROOT_NOT_VERIFIED")
    require(inventory["root"]["native_metadata"]["id"] == folder_id, "INVENTORY_FOLDER_MISMATCH")
    folder_path = inventory["root"]["native_metadata"]["path"]
    require(folder_path.startswith("/") and "\\" not in folder_path, "INVALID_LIBRARY_FOLDER_PATH")
    require(folder_path == "/" or all(p and p not in (".", "..") for p in folder_path[1:].split("/")),
            "INVALID_LIBRARY_FOLDER_PATH")
    require(not expected_folder_path or folder_path == expected_folder_path, "INVENTORY_FOLDER_PATH_MISMATCH")
    require(inventory["traversal"]["complete"] is True and not inventory["errors"], "INCOMPLETE_INVENTORY")
    files = []
    for source in inventory["files"]:
        relative = source["relative_path"]
        require(relative and not relative.startswith("/") and "\\" not in relative, "INVALID_LIBRARY_RELATIVE_PATH")
        require(all(p and p not in (".", "..") for p in relative.split("/")), "INVALID_LIBRARY_RELATIVE_PATH")
        require(source["kind"] == "file" and source["classification"] == "ordinary_library_file",
                "INVALID_LIBRARY_FILE")
        require(source["library_path"] == folder_path.rstrip("/") + "/" + relative, "LIBRARY_PATH_MISMATCH")
        require(isinstance(source["size_bytes"], int) and 0 <= source["size_bytes"] <= 256 * 1024 * 1024,
                "INVALID_LIBRARY_FILE_SIZE")
        require(source["library_file_id"] and source["file_id"], "INVALID_LIBRARY_FILE_ID")
        files.append(dict(libraryId=source["library_file_id"], path=relative,
                          transportId=source["file_id"], revision=source["version_id"],
                          bytes=source["size_bytes"], modifiedAt=source["modified_at"], mime=source["mime_type"]))
    require(len({f["libraryId"] for f in files}) == len(files), "DUPLICATE_LIBRARY_FILE_ID")
    require(len({f["path"] for f in files}) == len(files), "DUPLICATE_LIBRARY_PATH")
    files = [f for f in files if "/" in f["path"] or not f["path"].lower().endswith(".zip")]
    return dict(schema_version=3, folder=dict(id=folder_id, path=folder_path), complete=True,
                files=sorted(files, key=lambda f: f["libraryId"]))


def open_regular_beneath(base_fd, relative):
    directory_flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    file_flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
    if hasattr(os, "O_CLOEXEC"):
        directory_flags |= os.O_CLOEXEC
        file_flags |= os.O_CLOEXEC
    current_fd = os.dup(base_fd)
    try:
        for component in relative.split("/")[:-1]:
            try:
                next_fd = os.open(component, directory_flags, dir_fd=current_fd)
            except OSError as error:
                raise ValueError("SOURCE_PATH_NOT_CONFINED") from error
            os.close(current_fd)
            current_fd = next_fd
        try:
            file_fd = os.open(relative.split("/")[-1], file_flags, dir_fd=current_fd)
        except OSError as error:
            raise ValueError("SOURCE_PATH_NOT_CONFINED") from error
    finally:
        os.close(current_fd)
    try:
        metadata = os.fstat(file_fd)
        require(stat.S_ISREG(metadata.st_mode), "SOURCE_FILE_NOT_REGULAR")
        return os.fdopen(file_fd, "rb"), metadata
    except Exception:
        os.close(file_fd)
        raise


def copy_and_hash(source, destination, expected_size):
    digest = hashlib.sha256()
    size = 0
    while block := source.read(1024 * 1024):
        size += len(block)
        require(size <= expected_size, "FILE_SIZE_MISMATCH")
        digest.update(block)
        destination.write(block)
    require(size == expected_size, "FILE_SIZE_MISMATCH")
    return digest.hexdigest()


def write_pack(output, index, group, base_fd):
    target = output / f"pack-{index:04d}.zip"
    manifest = []
    with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as archive:
        for f in group:
            source, metadata = open_regular_beneath(base_fd, f["path"])
            with source:
                require(metadata.st_size == f["bytes"], "FILE_SIZE_MISMATCH")
                with archive.open("files/" + f["libraryId"], "w") as destination:
                    digest = copy_and_hash(source, destination, f["bytes"])
            manifest.append(dict(libraryId=f["libraryId"], metadataAfter=f, sha256=digest))
        archive.writestr("manifest.json", json.dumps(dict(files=manifest)))
    require(target.stat().st_size <= 8 * 1024 * 1024, "CORPUS_PACK_TOO_LARGE")
    return dict(path=str(target), files=len(group), sha256=hashlib.sha256(target.read_bytes()).hexdigest())


def stage_single(output, index, f, base_fd):
    target = output / f"{index:04d}"
    source, metadata = open_regular_beneath(base_fd, f["path"])
    with source:
        require(metadata.st_size == f["bytes"], "FILE_SIZE_MISMATCH")
        with target.open("wb") as destination:
            digest = copy_and_hash(source, destination, f["bytes"])
    return dict(libraryId=f["libraryId"], metadataAfter=f, sha256=digest, localPath=str(target))


def save_json(path, value):
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", prefix=f".{path.name}-",
                                         dir=path.parent, delete=False) as stream:
            temporary = Path(stream.name)
            json.dump(value, stream, ensure_ascii=False, indent=2)
            stream.write("\n")
        os.replace(temporary, path)
    except BaseException:
        if temporary is not None:
            temporary.unlink(missing_ok=True)
        raise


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
    output = Path(args.output).resolve()
    if not args.files:
        output.mkdir(parents=True, exist_ok=True)
        save_json(output / "manifest.json", before)
        print(json.dumps(dict(files=len(before["files"]), bytes=sum(f["bytes"] for f in before["files"]))))
        return
    require(args.after, "A fresh after-inventory is required")
    after = normalize(args.after, folder_id, folder_path)
    require(before == after, "SOURCE_CHANGED_REINVENTORY_REQUIRED")
    selected = before["files"]
    if args.missing:
        status = json.loads(Path(args.missing).read_text())
        missing = {f["libraryId"] for f in status["missing"]}
        selected = [f for f in selected if f["libraryId"] in missing]
        require(len(selected) == len(missing), "MISSING_SELECTION_MISMATCH")
    base = Path(args.files).resolve(strict=True)
    require(not output.is_relative_to(base), "OUTPUT_MUST_BE_OUTSIDE_SOURCE_MIRROR")
    groups, batch, batch_bytes, singles = [], [], 0, []
    for f in selected:
        if f["bytes"] > 7 * 1024 * 1024:
            singles.append(f); continue
        if len(batch) >= 100 or batch_bytes + f["bytes"] > 7 * 1024 * 1024:
            groups.append(batch); batch, batch_bytes = [], 0
        batch.append(f); batch_bytes += f["bytes"]
    if batch:
        groups.append(batch)
    base_flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    if hasattr(os, "O_CLOEXEC"):
        base_flags |= os.O_CLOEXEC
    output.mkdir(parents=True, exist_ok=True)
    # Keep completed generations available to consumers of earlier transfers.
    generation = Path(tempfile.mkdtemp(prefix="transfer-", dir=output))
    try:
        base_fd = os.open(base, base_flags)
        try:
            packs = [write_pack(generation, index, group, base_fd) for index, group in enumerate(groups)]
            if singles:
                single_output = generation / "single-files"
                single_output.mkdir()
                singles = [stage_single(single_output, index, f, base_fd) for index, f in enumerate(singles)]
        finally:
            os.close(base_fd)
        save_json(output / "manifest.json", before)
        save_json(output / "transfer.json", dict(packs=packs, singleFiles=singles, sourceFiles=len(selected)))
    except Exception:
        shutil.rmtree(generation)
        raise
    print(json.dumps(dict(packs=len(packs), singleFiles=len(singles), files=len(selected))))


if __name__ == "__main__":
    main()
