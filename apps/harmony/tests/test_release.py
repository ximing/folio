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
import sign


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


class SigningTest(unittest.TestCase):
    def test_release_needs_matching_digest_and_embedded_hap(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "Folio-HarmonyOS-0.2.0-unsigned.zip"
            with ZipFile(path, "w") as archive:
                archive.writestr(path.stem + ".app", b"pack")
                archive.writestr(path.stem + ".hap", b"standalone hap")
            with self.assertRaisesRegex(ValueError, "sha256"):
                sign.inputs(path, "0" * 64)
            digest = hashlib.sha256(path.read_bytes()).hexdigest()
            with patch.object(release, "verify", return_value=b"different hap"):
                with self.assertRaisesRegex(ValueError, "differs"):
                    sign.inputs(path, digest)
            with patch.object(release, "verify", return_value=b"standalone hap"):
                self.assertEqual(sign.inputs(path, digest),
                                 ("release", "0.2.0", {"app": b"pack", "hap": b"standalone hap"}))

    def test_refuse_wrong_identity_expired_or_device_bound_release(self):
        profile = {"type": "release", "app-distribution-type": "app_gallery",
                   "bundle-info": {"bundle-name": release.BUNDLE, "app-identifier": "123"},
                   "validity": {"not-before": 1, "not-after": 99}}
        with patch.object(sign.time, "time", return_value=50):
            for change in [{"type": "debug"}, {"bundle-info": {"bundle-name": "other"}},
                           {"validity": {"not-before": 1, "not-after": 40}},
                           {"debug-info": {"device-ids": ["test"]}}, {"app-distribution-type": "enterprise"}]:
                with self.subTest(change=change), self.assertRaises(ValueError):
                    sign.check_profile({"verifiedPassed": True, "content": {**profile, **change}}, "release", "123")
            with self.assertRaises(ValueError):
                sign.check_profile({"verifiedPassed": True, "content": profile}, "release", "456")
            with self.assertRaises(ValueError):
                sign.check_profile({"verifiedPassed": False, "content": profile}, "release", "123")

    def test_reject_modified_payload_but_allow_hap_page_map(self):
        with tempfile.TemporaryDirectory() as folder:
            src, dst = Path(folder) / "input.hap", Path(folder) / "signed.hap"
            with ZipFile(src, "w") as archive:
                archive.writestr("code", b"original")
            for content in (b"original", b"changed"):
                with ZipFile(dst, "w") as archive:
                    archive.writestr(".pages.info", b"map")
                    archive.writestr("code", content)
                if content == b"original":
                    sign.check_payload(src, dst)
                else:
                    with self.assertRaisesRegex(ValueError, "payload"):
                        sign.check_payload(src, dst)

    def test_signed_outputs_leave_original_checksums_alone(self):
        with tempfile.TemporaryDirectory() as folder:
            out = Path(folder)
            unsigned = out / "SHA256SUMS-HarmonyOS.txt"
            unsigned.write_text("original")
            with patch("builtins.print"):
                release.write_assets(out, "0.2.0", b"hap", b"app", signed=True)
            self.assertEqual(unsigned.read_text(), "original")
            for line in (out / "SHA256SUMS-HarmonyOS-signed.txt").read_text().splitlines():
                digest, filename = line.split("  ")
                self.assertEqual(hashlib.sha256((out / filename).read_bytes()).hexdigest(), digest)
            with ZipFile(out / "Folio-HarmonyOS-0.2.0-signed.zip") as archive:
                self.assertEqual(archive.read("Folio-HarmonyOS-0.2.0-signed.app"), b"app")
                self.assertEqual(archive.read("Folio-HarmonyOS-0.2.0-signed.hap"), b"hap")
