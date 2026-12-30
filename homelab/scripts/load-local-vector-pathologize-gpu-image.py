import os
import re
import shutil
import socket
import subprocess
import sys

SOCKET = "/run/vector-pathologize-image-import/import.sock"
IMAGE = "ghcr.io/robbie-palmer/pathologize-gpu-benchmark"
INFERENCE_IMAGE = "ghcr.io/robbie-palmer/pathologize-dicom-inference-pilot"
UPLOAD_END = b"pathologize-image-upload-complete\n"


def load_image() -> str:
    archive = os.environ.get("PATHOLOGIZE_VECTOR_INFERENCE_ARCHIVE")
    image = INFERENCE_IMAGE if archive else IMAGE
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as peer:
        peer.settimeout(900)
        peer.connect(SOCKET)
        if archive:
            with open(archive, "rb") as source, peer.makefile("wb") as output:
                shutil.copyfileobj(source, output, length=1024 * 1024)
        else:
            subprocess.run(
                [
                    "docker",
                    "image",
                    "save",
                    "--platform",
                    "linux/amd64",
                    f"{IMAGE}:0.2.0",
                ],
                stdout=peer,
                timeout=600,
                check=True,
            )
        peer.sendall(UPLOAD_END)
        peer.shutdown(socket.SHUT_WR)
        with peer.makefile("r", encoding="ascii") as response:
            reference = response.read(256).strip()
        if not re.fullmatch(rf"{re.escape(image)}@sha256:[0-9a-f]{{64}}", reference):
            raise ValueError(
                reference or "Vector closed the connection without an image digest"
            )
        return reference


def main() -> int:
    try:
        print(load_image())
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        print(
            f"Could not load the Pathologize image through {SOCKET}: {error}",
            file=sys.stderr,
        )
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
