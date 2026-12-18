"""Recover pinned EIDC 2015 members from a local ZIP prefix.

Only the two named members are verified, never the whole ZIP. Files are
retained in OUTPUT_DIR/data using their original names. Re-run after the
download grows. Use verify-finnpeat.py separately for supporting metadata
and emissions totals.
Exit 0 for both files, 2 for a partial prefix, 1 for an error.
"""

import argparse
import hashlib
import json
import os
from pathlib import Path
import runpy
import struct
import tempfile
import zlib


source = runpy.run_path(str(Path(__file__).with_name("verify-finnpeat.py")))
TARGETS = {source[k]: source["expected"][source[k]] for k in ("baseline", "restoration")}
CHUNK = 128 * 1024


def read(stream, size):
    value = stream.read(size)
    if len(value) != size:
        raise EOFError("Incomplete ZIP prefix")
    return value


def inflate(stream, declared, limit=0xFFFFFFFF, write=None):
    start = stream.tell()
    decoder = zlib.decompressobj(-15)
    size = crc = 0
    pending = b""
    while not decoder.eof:
        if not pending:
            pending = stream.read(CHUNK)
            if not pending:
                raise EOFError("Incomplete DEFLATE stream")
        block = decoder.decompress(pending, CHUNK)
        pending = decoder.unconsumed_tail
        size += len(block)
        if size > limit:
            raise ValueError("Unexpected member size")
        crc = zlib.crc32(block, crc)
        if write:
            write(block)
    # A read can straddle the descriptor and the next member. Only the end
    # of the raw DEFLATE stream establishes the boundary, never a PK search.
    stream.seek(-len(decoder.unused_data), os.SEEK_CUR)
    actual = crc, stream.tell() - start, size
    if declared is None:
        first = read(stream, 4)
        if first == b"PK\x07\x08":
            first = read(stream, 4)
        declared = struct.unpack("<3I", first + read(stream, 8))
    if actual != declared:
        raise ValueError("ZIP CRC or size mismatch")
    return size


def retain(stream, declared, directory, name):
    size, expected = TARGETS[name]
    target = directory / name
    target.parent.mkdir(parents=True, exist_ok=True)
    if target.parent.resolve() != directory.resolve() / "data" or target.is_symlink():
        raise ValueError(f"Unsafe destination for {name}")

    def check(output=None):
        digest = hashlib.sha256()

        def write(block):
            digest.update(block)
            if output is not None:
                output.write(block)

        count = inflate(stream, declared, size, write)
        if count != size or digest.hexdigest() != expected:
            raise ValueError(f"Unexpected size or SHA-256 for {name}")

    if target.exists():
        if not target.is_file() or target.stat().st_size != size:
            raise ValueError(f"Refusing to overwrite {name}")
        previous = hashlib.sha256()
        with target.open("rb") as saved:
            for block in iter(lambda: saved.read(CHUNK), b""):
                previous.update(block)
        if previous.hexdigest() != expected:
            raise ValueError(f"Refusing to overwrite {name}")
        check()
        return

    with tempfile.TemporaryDirectory(dir=target.parent) as staging:
        staged = Path(staging) / target.name
        with staged.open("xb") as temp:
            check(temp)
        # A hard link publishes the complete file atomically, failing if
        # another process claimed the destination while we read.
        os.link(staged, target)


def scan(stream, directory, verified):
    while len(verified) < len(TARGETS):
        signature = read(stream, 4)
        if signature in (b"PK\x01\x02", b"PK\x05\x06"):
            raise EOFError("Missing 2015 member")
        if signature != b"PK\x03\x04":
            raise ValueError("Invalid local ZIP header")
        _, flags, method, _, _, crc, compressed, size, length, extra = struct.unpack(
            "<5H3I2H", read(stream, 26)
        )
        raw_name = read(stream, length)
        read(stream, extra)
        if flags & ~0x80E or 0xFFFFFFFF in (compressed, size):
            raise ValueError("Unsupported ZIP flags or ZIP64 entry")
        name = next((key for key in TARGETS if key.encode() == raw_name), None)
        if not name and not flags & 8:
            stream.seek(compressed, os.SEEK_CUR)
            continue
        if method != 8:
            raise ValueError("Expected a DEFLATE member")
        declared = None if flags & 8 else (crc, compressed, size)
        if not name:
            inflate(stream, declared)
            continue
        if name in verified:
            raise ValueError(f"Duplicate member {name}")
        retain(stream, declared, directory, name)
        verified.append(name)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("--output-dir", type=Path, required=True)
    args = parser.parse_args(argv)
    verified = []
    report = {"verified": verified, "archive_verified": False}
    try:
        with args.archive.open("rb") as stream:
            scan(stream, args.output_dir, verified)
    except EOFError as error:
        report.update(status="partial", reason=str(error))
        code = 2
    except (ValueError, OSError, zlib.error) as error:
        report.update(status="error", reason=str(error))
        code = 1
    else:
        report.update(status="pair_verified")
        code = 0
    report["missing"] = [name for name in TARGETS if name not in verified]
    print(json.dumps(report, indent=2))
    return code


if __name__ == "__main__":
    raise SystemExit(main())
