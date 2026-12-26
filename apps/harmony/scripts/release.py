"""Build one unsigned App Pack and publish its exact embedded entry HAP."""
import argparse
import gzip
import hashlib
import io
import json
import os
from pathlib import Path
import re
import subprocess
from zipfile import ZipFile, ZIP_DEFLATED

ROOT = Path(__file__).resolve().parents[1]
PROFILE = ROOT / "AppScope/app.json5"
BUNDLE = "plus.aimo.folio"


def version(tag):
    match = re.fullmatch(r"(?:harmony-v|mobile-v|v)?(0|[1-9][0-9]*)\.(0|[1-9][0-9]?)\.(0|[1-9][0-9]?)", tag)
    if not match:
        raise ValueError("Expected a release tag such as harmony-v0.2.0 or v0.6.2")
    major, minor, patch = map(int, match.groups())
    code = major * 10000 + minor * 100 + patch
    if not 1 <= code <= 2147483647:
        raise ValueError("Invalid version code")
    return ".".join(match.groups()), code


def verify(pack, name, code):
    with ZipFile(io.BytesIO(pack)) as archive:
        summary = json.loads(archive.read("pack.info"))["summary"]
        if (summary["app"]["bundleName"] != BUNDLE or
                summary["app"]["version"] != {"code": code, "name": name}):
            raise ValueError("App Pack version or bundle mismatch")
        hap = archive.read("entry-default.hap")
    with ZipFile(io.BytesIO(hap)) as archive:
        meta = json.loads(archive.read("module.json"))
        app = meta["app"]
        if (app.get("debug") is not False or app["bundleName"] != BUNDLE or
                app["versionCode"] != code or app["versionName"] != name):
            raise ValueError("Expected a release HAP matching the App Pack")
        if not {"phone", "tablet"}.issubset(meta["module"]["deviceTypes"]):
            raise ValueError("Missing phone or tablet support")
        if archive.testzip() or not archive.read("ets/modules.abc"):
            raise ValueError("Corrupt HAP or missing ArkTS module")
        folder = "resources/rawfile/dictionary/"
        source = ROOT.parents[1] / "packages/api-client/dictionary"
        rows = b"\n".join(archive.read(folder + letter + ".tsv") for letter in "abcdefghijklmnopqrstuvwxyz")
        if (rows != gzip.decompress((source / "ecdict.tsv.gz").read_bytes()).rstrip() or
                archive.read(folder + "LICENSE.txt") != (source / "LICENSE").read_bytes()):
            raise ValueError("Dictionary or license mismatch")
    return hap


def checksums(files):
    return "".join(f"{hashlib.sha256(data).hexdigest()}  {filename}\n" for filename, data in files.items())


def package(pack, output, name, code):
    hap = verify(pack, name, code)
    write_assets(output, name, hap, pack, signed=False)


def write_assets(output, name, hap, pack, *, signed):
    suffix = "signed" if signed else "unsigned"
    stem = f"Folio-HarmonyOS-{name}-{suffix}"
    files = {stem + ".hap": hap, stem + ".app": pack}
    output.mkdir(parents=True, exist_ok=True)
    (output / (stem + ".hap")).write_bytes(hap)
    if signed:
        (output / (stem + ".app")).write_bytes(pack)
    # GitHub may reject standalone .app files. Keep the App Pack in a ZIP.
    bundle = output / (stem + ".zip")
    with ZipFile(bundle, "w", ZIP_DEFLATED) as archive:
        for filename, data in files.items():
            archive.writestr(filename, data)
        archive.writestr("SHA256SUMS.txt", checksums(files))
    manifest = checksums({stem + ".hap": hap, bundle.name: bundle.read_bytes()})
    checksum_file = "SHA256SUMS-HarmonyOS-signed.txt" if signed else "SHA256SUMS-HarmonyOS.txt"
    (output / checksum_file).write_text(manifest)
    print(manifest, end="")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--tag", default="")
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    original = PROFILE.read_bytes()
    config = json.loads(original)
    app = config["app"]
    name, code = version(args.tag or app["versionName"])
    if not args.tag and code != app["versionCode"]:
        raise ValueError("versionName and versionCode in AppScope disagree")
    if json.loads((ROOT / "build-profile.json5").read_bytes())["app"]["signingConfigs"]:
        raise ValueError("Use a clean checkout without local signing credentials")
    print(f"Building unsigned {BUNDLE} {name} ({code})", flush=True)
    try:
        if (name, code) != (app["versionName"], app["versionCode"]):
            app.update(versionName=name, versionCode=code)
            PROFILE.write_text(json.dumps(config, indent=2) + "\n")
        subprocess.run(["bash", "scripts/build.sh"], check=True, cwd=ROOT,
                       env={**os.environ, "BUILD_TARGET": "app", "BUILD_MODE": "release"})
    finally:
        if PROFILE.read_bytes() != original:
            PROFILE.write_bytes(original)
    pack, = (ROOT / "build/outputs/default").glob("*-default-unsigned.app")
    package(pack.read_bytes(), args.output or ROOT / "build/releases" / name, name, code)


if __name__ == "__main__":
    main()
