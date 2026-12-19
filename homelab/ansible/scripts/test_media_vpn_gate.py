import os
import pathlib
import stat
import subprocess
import tempfile
import unittest


GATE_PATH = (
    pathlib.Path(__file__).parents[2]
    / "k3s"
    / "overlays"
    / "home-media"
    / "media-vpn-gate.sh"
)


class MediaVpnGateTests(unittest.TestCase):
    def test_vpn_outage_stops_acquisition_and_restores_jellyfin(self):
        with tempfile.TemporaryDirectory() as temporary_directory:
            temporary = pathlib.Path(temporary_directory)
            fake_bin = temporary / "bin"
            kubectl_dir = temporary / ".local/share/mise/installs/aqua-kubernetes-kubernetes-kubectl/test"
            fake_bin.mkdir()
            kubectl_dir.mkdir(parents=True)
            calls = temporary / "kubectl-calls"

            route = fake_bin / "route"
            route.write_text("#!/bin/sh\nprintf '   interface: en1\\n'\n", encoding="utf-8")
            route.chmod(route.stat().st_mode | stat.S_IXUSR)

            kubectl = kubectl_dir / "kubectl"
            kubectl.write_text(
                "#!/bin/sh\n"
                'printf "%s\\n" "$*" >> "$KUBECTL_CALLS"\n'
                'case " $* " in\n'
                '  *" get deployment jellyfin "*) printf "0" ;;\n'
                '  *" get deployment "*) printf "1" ;;\n'
                "esac\n",
                encoding="utf-8",
            )
            kubectl.chmod(kubectl.stat().st_mode | stat.S_IXUSR)

            environment = {
                **os.environ,
                "HOME": str(temporary),
                "PATH": f"{fake_bin}:{os.environ['PATH']}",
                "KUBECTL_CALLS": str(calls),
            }
            subprocess.run(
                ["bash", str(GATE_PATH)],
                check=True,
                capture_output=True,
                text=True,
                env=environment,
            )

            invocations = calls.read_text(encoding="utf-8")
            self.assertIn("scale deployment jellyfin --replicas 1", invocations)
            for application in ("prowlarr", "sonarr", "radarr", "qbittorrent"):
                self.assertIn(f"scale deployment {application} --replicas 0", invocations)


if __name__ == "__main__":
    unittest.main()
