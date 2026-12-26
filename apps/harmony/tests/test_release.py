"""Exercise version mapping and packaging without DevEco or signing credentials."""
import hashlib
import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
from zipfile import ZipFile

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import release


class ReleaseTest(unittest.TestCase):
    def test_release_tags(self):
        for prefix in ("", "v", "mobile-v", "harmony-v"):
            self.assertEqual(release.version(prefix + "1.2.3"), ("1.2.3", 10203))
        for tag in ("v0.0.0", "v1.100.0", "1.1.100", "v0.1.02", "harmony-v1.0.0-rc", "v1.2.3\n", "-d"):
            with self.subTest(tag=tag), self.assertRaises(ValueError):
                release.version(tag)

    def test_tag_override_is_scoped_to_the_build(self):
        with tempfile.TemporaryDirectory() as tmp:
            profile = Path(tmp) / "app.json5"
            before = release.PROFILE.read_bytes()
            profile.write_bytes(before)

            def fail_build(*args, **kwargs):
                app = json.loads(profile.read_bytes())["app"]
                self.assertEqual((app["versionName"], app["versionCode"]), ("2.1.3", 20103))
                raise subprocess.CalledProcessError(1, args[0])

            with (patch.object(release, "PROFILE", profile),
                  patch.object(sys, "argv", ["release.py", "--tag", "v2.1.3"]),
                  patch.object(subprocess, "run", fail_build),
                  self.assertRaises(subprocess.CalledProcessError)):
                release.main()
            self.assertEqual(profile.read_bytes(), before)

    def test_archive_and_public_checksums(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp)
            with patch.object(release, "verify", return_value=b"entry hap"):
                release.package(b"app pack", out, "0.2.0", 200)
            public = (out / "SHA256SUMS-HarmonyOS.txt").read_text().splitlines()
            self.assertFalse((out / "SHA256SUMS.txt").exists())
            self.assertEqual(len(public), 2)
            for line in public:
                digest, filename = line.split("  ")
                self.assertEqual(hashlib.sha256((out / filename).read_bytes()).hexdigest(), digest)
            with ZipFile(next(out.glob("*.zip"))) as archive:
                self.assertEqual(archive.read("Folio-HarmonyOS-0.2.0-unsigned.hap"), next(out.glob("*.hap")).read_bytes())
                self.assertEqual(archive.read("Folio-HarmonyOS-0.2.0-unsigned.app"), b"app pack")
                for line in archive.read("SHA256SUMS.txt").decode().splitlines():
                    digest, filename = line.split("  ")
                    self.assertEqual(hashlib.sha256(archive.read(filename)).hexdigest(), digest)

    def test_reject_wrong_version(self):
        pack = io.BytesIO()
        with ZipFile(pack, "w") as archive:
            archive.writestr("pack.info", json.dumps({"summary": {"app": {
                "bundleName": release.BUNDLE, "version": {"name": "0.1.0", "code": 100}
            }}}))
        with self.assertRaisesRegex(ValueError, "version"):
            release.verify(pack.getvalue(), "0.2.0", 200)
