import json
import re
import shutil
import socket
import struct
import subprocess
import sys
import tarfile
from tempfile import TemporaryFile
from time import monotonic, sleep
from typing import BinaryIO

IMAGE = "ghcr.io/robbie-palmer/pathologize-gpu-benchmark"
TAG = f"{IMAGE}:0.2.0"
ALLOWED_TAGS = {TAG, "ghcr.io/robbie-palmer/pathologize-dicom-inference-pilot:vector"}
DIGEST = re.compile(r"sha256:[0-9a-f]{64}")
BLOB_PATH = re.compile(r"blobs/sha256/[0-9a-f]{64}")
UPLOAD_LIMIT = 16 * 1024**3
METADATA_LIMIT = 1024 * 1024
VECTOR_HOST = "vector-development"
CONTAINERD_NAMESPACE = "k8s.io"
UPLOAD_END = b"pathologize-image-upload-complete\n"


class ImageTarMember(tarfile.TarInfo):
    def _proc_member(self, image: tarfile.TarFile) -> tarfile.TarInfo:
        # Docker's OCI files fit ordinary tar headers. Reject extended headers so
        # containerd and tarfile see the same filenames and sizes.
        if self.type not in (tarfile.REGTYPE, tarfile.AREGTYPE, tarfile.DIRTYPE):
            raise ValueError("image archive contains an unexpected member type")
        if self.size < 0 or (self.isdir() and self.size != 0):
            raise ValueError("image archive contains an invalid member size")
        return super()._proc_member(image)


def unique_metadata(pairs: list[tuple[str, object]]) -> dict[str, object]:
    # Containerd matches JSON struct fields case-insensitively.
    if len({key.casefold() for key, _ in pairs}) != len(pairs):
        raise ValueError("image metadata contains duplicate fields")
    return dict(pairs)


def receive_archive(peer: socket.socket, archive: BinaryIO) -> None:
    received = 0
    while chunk := peer.recv(1024 * 1024):
        received += len(chunk)
        if received > UPLOAD_LIMIT + len(UPLOAD_END):
            raise ValueError("image upload exceeds 16 GiB")
        archive.write(chunk)
    size = received - len(UPLOAD_END)
    if size < 1024 or size % 512:
        raise ValueError("incomplete image archive")
    archive.seek(size)
    if archive.read() != UPLOAD_END:
        raise ValueError("image upload was interrupted")
    archive.truncate(size)
    archive.seek(-1024, 2)
    if archive.read() != bytes(1024):
        raise ValueError("incomplete image archive")
    archive.seek(0)


def read_archive_metadata(archive: BinaryIO) -> tuple[set[str], dict[str, object]]:
    members: set[str] = set()
    metadata = {}
    with tarfile.open(fileobj=archive, mode="r:", tarinfo=ImageTarMember) as image:
        for member in image:
            name = member.name
            if name in members or len(members) >= 1024:
                raise ValueError("image archive contains duplicate or too many entries")
            members.add(name)
            if member.isdir() and name in {"blobs", "blobs/sha256"}:
                continue
            if not member.isreg() or member.sparse is not None:
                raise ValueError("image archive contains an unexpected member type")
            if BLOB_PATH.fullmatch(name):
                continue
            metadata[name] = read_metadata_member(image, member)
    return members, metadata


def read_metadata_member(image: tarfile.TarFile, member: tarfile.TarInfo) -> object:
    if member.name not in {"oci-layout", "index.json", "manifest.json"}:
        raise ValueError("image archive contains an unexpected member")
    if not 0 < member.size <= METADATA_LIMIT:
        raise ValueError("invalid image metadata size")
    entry = image.extractfile(member)
    if entry is None:
        raise ValueError("missing image metadata")
    with entry:
        return json.load(entry, object_pairs_hook=unique_metadata)


def image_target(index: object) -> tuple[str, str]:
    if not isinstance(index, dict) or index.get("schemaVersion") != 2:
        raise ValueError("unsupported image index")
    targets = []
    for manifest in index["manifests"]:
        annotations = manifest.get("annotations", {})
        name = annotations.get("io.containerd.image.name")
        ref = annotations.get("org.opencontainers.image.ref.name")
        if (
            name is None
            and ref is None
            and "io.containerd.manifest.subject" in annotations
        ):
            continue
        if name not in ALLOWED_TAGS or ref not in (None, name.rsplit(":", 1)[1], name):
            raise ValueError(
                "image archive contains a reference outside the benchmark tag"
            )
        targets.append((name, manifest["digest"]))
    if len(targets) != 1 or not DIGEST.fullmatch(targets[0][1]):
        raise ValueError("expected one tagged benchmark image")
    return targets[0]


def archive_image(archive: BinaryIO) -> tuple[str, str]:
    members, metadata = read_archive_metadata(archive)
    if metadata.get("oci-layout") != {"imageLayoutVersion": "1.0.0"}:
        raise ValueError("a Docker OCI archive is required")
    tag, digest = image_target(metadata["index.json"])
    if f"blobs/sha256/{digest[7:]}" not in members:
        raise ValueError("image manifest is missing")
    archive.seek(0)
    return tag, digest


def k3s(*args: str, stdin: BinaryIO | None = None) -> str:
    command = subprocess.run(
        ["k3s", *args],
        stdin=stdin if stdin is not None else subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        text=True,
        timeout=360,
        check=True,
    )
    return command.stdout


def containerd_digest(reference: str) -> str | None:
    images = k3s(
        "ctr",
        "--namespace",
        CONTAINERD_NAMESPACE,
        "images",
        "list",
        f"name=={reference}",
    )
    for line in images.splitlines()[1:]:
        fields = line.split()
        if len(fields) >= 3 and fields[0] == reference:
            return fields[2]
    return None


def import_archive(archive: BinaryIO, tag: str, digest: str) -> str:
    repository = tag.rsplit(":", 1)[0]
    reference = f"{repository}@{digest}"
    k3s(
        "ctr",
        "--namespace",
        CONTAINERD_NAMESPACE,
        "images",
        "import",
        "--local",
        "--no-unpack",
        "--platform",
        "linux/amd64",
        "--base-name",
        repository,
        "-",
        stdin=archive,
    )
    if containerd_digest(tag) != digest:
        raise ValueError("containerd did not import the submitted manifest")
    k3s(
        "ctr",
        "--namespace",
        CONTAINERD_NAMESPACE,
        "images",
        "tag",
        "--force",
        tag,
        reference,
    )
    if containerd_digest(reference) != digest:
        raise ValueError("containerd could not verify the digest alias")

    deadline = monotonic() + 10
    while True:
        try:
            image = json.loads(k3s("crictl", "inspecti", reference))
            if reference in image["status"]["repoDigests"]:
                return reference
        except subprocess.CalledProcessError:
            pass  # CRI learns about the alias asynchronously.
        if monotonic() >= deadline:
            raise ValueError("CRI could not resolve the digest alias")
        sleep(0.25)


def serve(peer: socket.socket) -> str:
    credentials = peer.getsockopt(
        socket.SOL_SOCKET, socket.SO_PEERCRED, struct.calcsize("3i")
    )
    _, uid, _ = struct.unpack("3i", credentials)
    if uid != 2000:
        raise ValueError("image imports require the Vector workspace identity")
    if socket.gethostname() != VECTOR_HOST:
        raise ValueError("image import is only available on Vector")
    location = k3s(
        "kubectl",
        "get",
        "node",
        VECTOR_HOST,
        "-o",
        r"jsonpath={.metadata.labels.homelab\.dev/location}",
    )
    if location != "home":
        raise ValueError("unexpected Vector node location")
    if shutil.disk_usage("/var/lib/rancher/k3s").free < 3 * UPLOAD_LIMIT:
        raise ValueError("insufficient free space for an image import")
    peer.settimeout(30)
    with TemporaryFile() as archive:
        receive_archive(peer, archive)
        return import_archive(archive, *archive_image(archive))


def main() -> int:
    with socket.socket(fileno=0) as peer:
        try:
            reference = serve(peer)
        except (
            OSError,
            ValueError,
            KeyError,
            TypeError,
            AttributeError,
            tarfile.TarError,
            subprocess.SubprocessError,
        ) as error:
            print(f"Pathologize image import failed: {error}", file=sys.stderr)
            try:
                peer.sendall(
                    b"Import failed. Check the Vector image importer journal.\n"
                )
            except OSError:
                pass
            return 1
        peer.sendall(f"{reference}\n".encode())
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
