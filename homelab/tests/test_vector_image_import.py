import importlib.util
import io
import json
import socket
import struct
import subprocess
import tarfile
import unittest
from pathlib import Path
from unittest.mock import patch

IMPORTER = (
    Path(__file__).resolve().parents[2] / "nix"
    / "hosts/vector-development/scripts/import-pathologize-gpu-image.py"
)
SPEC = importlib.util.spec_from_file_location("vector_image_import", IMPORTER)
assert SPEC is not None
assert SPEC.loader is not None
importer = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(importer)

DIGEST = "sha256:" + "a" * 64
REFERENCE = f"{importer.IMAGE}@{DIGEST}"


def make_archive(
    *,
    references: tuple[str, ...] = (importer.TAG,),
    extra: tarfile.TarInfo | None = None,
) -> bytes:
    index = {
        "schemaVersion": 2,
        "manifests": [
            {
                "digest": DIGEST,
                "annotations": {"io.containerd.image.name": reference},
            }
            for reference in references
        ],
    }
    archive = io.BytesIO()
    with tarfile.open(fileobj=archive, mode="w") as image:
        for name, data in (
            ("index.json", json.dumps(index).encode()),
            ("oci-layout", b'{"imageLayoutVersion":"1.0.0"}'),
            (f"blobs/sha256/{DIGEST[7:]}", b"manifest"),
        ):
            member = tarfile.TarInfo(name)
            member.size = len(data)
            image.addfile(member, io.BytesIO(data))
        if extra is not None:
            image.addfile(extra)
    return archive.getvalue()


class ImageImportTests(unittest.TestCase):
    def test_complete_upload_can_be_validated(self) -> None:
        client, server = socket.socketpair()
        with client, server:
            client.sendall(make_archive() + importer.UPLOAD_END)
            client.shutdown(socket.SHUT_WR)
            archive = io.BytesIO()
            importer.receive_archive(server, archive)
            self.assertEqual(importer.archive_image(archive), (importer.TAG, DIGEST))

    def test_saved_inference_pilot_has_its_own_alias(self) -> None:
        tag = "ghcr.io/robbie-palmer/pathologize-dicom-inference-pilot:vector"
        self.assertEqual(
            importer.archive_image(io.BytesIO(make_archive(references=(tag,)))),
            (tag, DIGEST),
        )

    def test_wrong_peer_cannot_call_k3s(self) -> None:
        client, server = socket.socketpair()
        with (
            client,
            server,
            patch.object(
                socket.socket,
                "getsockopt",
                return_value=struct.pack("3i", 1, 2001, 2000),
            ),
            patch.object(importer, "k3s") as k3s,
            self.assertRaisesRegex(ValueError, "workspace identity"),
        ):
            importer.serve(server)
        k3s.assert_not_called()

    def test_interrupted_or_oversized_upload_is_rejected(self) -> None:
        for payload, limit in (
            (make_archive(), importer.UPLOAD_LIMIT),
            (make_archive() + importer.UPLOAD_END, 100),
        ):
            client, server = socket.socketpair()
            with client, server, patch.object(importer, "UPLOAD_LIMIT", limit):
                client.sendall(payload)
                client.shutdown(socket.SHUT_WR)
                with self.assertRaises(ValueError):
                    importer.receive_archive(server, io.BytesIO())

    def test_archive_rejects_unrelated_tags_and_duplicate_members(self) -> None:
        for archive in (
            make_archive(references=(importer.TAG, "docker.io/library/alpine:latest")),
            make_archive(extra=tarfile.TarInfo("index.json")),
        ):
            with self.subTest(archive=archive[:32]), self.assertRaises(ValueError):
                importer.archive_image(io.BytesIO(archive))

    def test_rejects_extended_tar_headers_before_consuming_their_contents(self) -> None:
        member = tarfile.TarInfo("unexpected")
        member.type = tarfile.XHDTYPE
        member.pax_headers = {"path": "ignored"}
        archive = io.BytesIO(make_archive(extra=member))
        with self.assertRaisesRegex(ValueError, "unexpected member type"):
            importer.archive_image(archive)

    def test_rejects_duplicate_json_fields_case_insensitively(self) -> None:
        for key in ("Manifests", "manife\u017fts"):
            metadata = json.dumps({"manifests": [], key: []})
            with (
                self.subTest(key=key),
                self.assertRaisesRegex(ValueError, "duplicate fields"),
            ):
                json.loads(metadata, object_pairs_hook=importer.unique_metadata)

    def test_cri_verifies_exact_alias(self) -> None:
        archive = io.BytesIO(make_archive())
        not_ready = subprocess.CalledProcessError(1, "crictl")
        ready = json.dumps({"status": {"repoDigests": [REFERENCE]}})
        with (
            patch.object(
                importer, "k3s", side_effect=["", "", not_ready, ready]
            ) as k3s,
            patch.object(importer, "containerd_digest", return_value=DIGEST) as digest,
            patch.object(importer, "sleep"),
        ):
            self.assertEqual(
                importer.import_archive(archive, importer.TAG, DIGEST), REFERENCE
            )
        self.assertEqual(k3s.call_count, 4)
        self.assertEqual(k3s.call_args_list[0].kwargs["stdin"], archive)
        self.assertEqual(digest.call_args_list[0].args, (importer.TAG,))
        self.assertEqual(digest.call_args_list[1].args, (REFERENCE,))
        self.assertEqual(k3s.call_args.args, ("crictl", "inspecti", REFERENCE))

    def test_no_reference_is_returned_if_cri_only_knows_the_tag(self) -> None:
        archive = io.BytesIO(make_archive())
        with (
            patch.object(
                importer, "k3s", side_effect=["", "", '{"status":{"repoDigests":[]}}']
            ),
            patch.object(importer, "containerd_digest", return_value=DIGEST),
            patch.object(importer, "monotonic", side_effect=[0, 11]),
            self.assertRaisesRegex(ValueError, "CRI could not resolve"),
        ):
            importer.import_archive(archive, importer.TAG, DIGEST)
