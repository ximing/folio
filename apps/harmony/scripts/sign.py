"""Sign verified Folio packages locally using DevEco Studio on macOS."""
import argparse
import hashlib
import io
import json
import os
from pathlib import Path
import re
import ssl
import subprocess
import tempfile
import time
from zipfile import ZipFile

import release

IDE = Path(os.environ.get("DEVECO_HOME", "/Applications/DevEco-Studio.app/Contents"))
JAVA = IDE / "jbr/Contents/Home/bin/java"
TOOL = IDE / "sdk/default/openharmony/toolchains/lib/hap-sign-tool.jar"


def tool(work, command, *args):
    # JBR expands this argument file from a pipe. Keep passwords out of argv and logs.
    argv = ["-jar", TOOL, command, *args]
    payload = "\n".join(json.dumps(str(item), ensure_ascii=False) for item in argv) + "\n"
    result = subprocess.run([JAVA, "@/dev/stdin"], input=payload.encode(), cwd=work,
                            stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    if result.returncode or f"{command} success".encode() not in result.stdout:
        code = re.search(rb"ERROR: (\d+)", result.stdout)
        raise RuntimeError(f"{command} failed (code {code[1].decode() if code else result.returncode})")


def certificates(path):
    blocks = re.findall(r"-----BEGIN CERTIFICATE-----.*?-----END CERTIFICATE-----", path.read_text(), re.S)
    return {ssl.PEM_cert_to_DER_cert(block) for block in blocks}


def check_profile(data, mode, app_id):
    if data["verifiedPassed"] is not True:
        raise ValueError("Profile verification failed")
    profile = data["content"]
    bundle = profile["bundle-info"]
    if (profile["type"] != mode or bundle["bundle-name"] != release.BUNDLE or
            bundle["app-identifier"] != app_id):
        raise ValueError("Wrong profile type, bundle name or app ID")
    if not profile["validity"]["not-before"] <= time.time() < profile["validity"]["not-after"]:
        raise ValueError("Profile outside its validity period")
    if mode == "release":
        if profile.get("app-distribution-type") != "app_gallery" or "debug-info" in profile:
            raise ValueError("Expected an AppGallery profile without device IDs")
        return ssl.PEM_cert_to_DER_cert(bundle["distribution-certificate"])
    if not profile["debug-info"]["device-ids"]:
        raise ValueError("No registered debug devices")
    return ssl.PEM_cert_to_DER_cert(bundle["development-certificate"])


def inputs(source, digest):
    raw = source.read_bytes()
    if source.suffix == ".hap" and digest is None:
        with ZipFile(io.BytesIO(raw)) as archive:
            app = json.loads(archive.read("module.json"))["app"]
        name, code = release.version(app["versionName"])
        if (app["bundleName"] != release.BUNDLE or app.get("debug") is not True or
                app["versionCode"] != code):
            raise ValueError("Expected a Folio debug HAP")
        return "debug", name, {"hap": raw}

    match = re.fullmatch(r"Folio-HarmonyOS-(.+)-unsigned\.zip", source.name)
    if not match or hashlib.sha256(raw).hexdigest() != digest:
        raise ValueError("Expected a release ZIP and its trusted --sha256 digest")
    name, code = release.version(match[1])
    with ZipFile(io.BytesIO(raw)) as archive:
        pack = archive.read(source.stem + ".app")
        hap = release.verify(pack, name, code)
        if hap != archive.read(source.stem + ".hap"):
            raise ValueError("HAP differs from the App Pack")
    return "release", name, {"hap": hap, "app": pack}


def check_payload(src, dst):
    with ZipFile(src) as before, ZipFile(dst) as after:
        # The signer can reorder entries and add a code-signing page map to the HAP.
        original, result = set(before.namelist()), set(after.namelist())
        allowed = {".pages.info"} if src.suffix == ".hap" else set()
        if (len(original) != len(before.namelist()) or len(result) != len(after.namelist()) or
                original - result or result - original - allowed or after.testzip() or
                any(before.read(path) != after.read(path) for path in original)):
            raise ValueError(f"{src.name} payload changed")


def sign(work, mode, files):
    home = Path.home() / ".config/folio" / f"harmony-{mode}"
    config = json.loads((home / "signing.json").read_bytes())
    profile = home / f"folio-{mode}.p7b"
    chain = Path(config["certificateChain"]).expanduser()
    report = work / "verified.json"
    tool(work, "verify-profile", "-inFile", profile, "-outFile", report)
    leaf = check_profile(json.loads(report.read_bytes()), mode, config["appId"])
    if leaf not in certificates(chain):
        raise ValueError("Certificate chain does not match profile")
    secret = Path(config["passwordFile"]).expanduser().read_text().rstrip("\r\n")
    signed = {}
    for ext, data in files.items():
        src, dst = work / f"unsigned.{ext}", work / f"signed.{ext}"
        src.write_bytes(data)
        options = ["-compatibleVersion", 20, "-signCode", 1] if ext == "hap" else []
        tool(work, "sign-app", "-mode", "localSign", "-keyAlias", config["alias"],
             "-keystoreFile", Path(config["keystore"]).expanduser(), "-keystorePwd", secret,
             "-keyPwd", secret, "-signAlg", "SHA256withECDSA", "-appCertFile", chain,
             "-profileFile", profile, "-inFile", src, "-outFile", dst, *options)
        cert, embedded = work / f"{ext}.cer", work / f"{ext}.p7b"
        tool(work, "verify-app", "-inFile", dst, "-outCertChain", cert, "-outProfile", embedded)
        if embedded.read_bytes() != profile.read_bytes() or leaf not in certificates(cert):
            raise ValueError(f"Unexpected {ext} signing identity")
        check_payload(src, dst)
        signed[ext] = dst.read_bytes()
        print(f"Verified {mode} {ext.upper()} signature, certificate, profile and payload")
    return signed


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", type=Path, help="Release ZIP or local debug HAP")
    parser.add_argument("--sha256", help="Required for release ZIP")
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    os.umask(0o077)
    mode, name, files = inputs(args.input, args.sha256)
    with tempfile.TemporaryDirectory() as folder:
        signed = sign(Path(folder), mode, files)
    out = args.output or release.ROOT / "build/releases" / name / mode
    out.mkdir(parents=True, exist_ok=True)
    if mode == "release":
        release.write_assets(out, name, signed["hap"], signed["app"], signed=True)
    else:
        (out / f"Folio-HarmonyOS-{name}-debug-signed.hap").write_bytes(signed["hap"])
    print(out)


if __name__ == "__main__":
    main()
