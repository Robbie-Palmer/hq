import importlib.util
import pathlib
import subprocess
import unittest
from unittest import mock


PROVISION_PATH = (
    pathlib.Path(__file__).parents[2]
    / "hosts"
    / "mac-mini"
    / "media-automation"
    / "scripts"
    / "provision.py"
)
K3S_PROVISION_PATH = (
    pathlib.Path(__file__).parents[3]
    / "kubernetes"
    / "apps"
    / "k3s"
    / "scripts"
    / "provision-media.sh"
)
SPEC = importlib.util.spec_from_file_location("media_provision", PROVISION_PATH)
assert SPEC is not None and SPEC.loader is not None
media_provision = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(media_provision)


class FakeApi:
    def __init__(self, responses):
        self.responses = responses
        self.puts = []

    def get(self, path):
        return self.responses[path]

    def put(self, path, payload):
        self.puts.append((path, payload))


class MediaProvisionTests(unittest.TestCase):
    def test_configures_prowlarr_outbound_proxy(self):
        config = {"id": 1, "proxyEnabled": False, "instanceName": "Prowlarr"}
        api = FakeApi({"/api/v1/config/host": config})

        with mock.patch.object(
            media_provision, "PROWLARR_PROXY_HOST", "media-vpn-proxy"
        ):
            media_provision.ensure_prowlarr_proxy(api)

        self.assertEqual(
            api.puts,
            [("/api/v1/config/host", {
                **config,
                "proxyEnabled": True,
                "proxyType": "http",
                "proxyHostname": "media-vpn-proxy",
                "proxyPort": 8888,
                "proxyUsername": "",
                "proxyPassword": "",
                "proxyBypassFilter": "localhost,127.0.0.1,*.media.svc.cluster.local",
                "proxyBypassLocalAddresses": True,
            })],
        )

    def test_leaves_matching_prowlarr_proxy_unchanged(self):
        config = {
            "proxyEnabled": True,
            "proxyType": "http",
            "proxyHostname": "media-vpn-proxy",
            "proxyPort": 8888,
            "proxyUsername": "",
            "proxyPassword": "",
            "proxyBypassFilter": "localhost,127.0.0.1,*.media.svc.cluster.local",
            "proxyBypassLocalAddresses": True,
        }
        api = FakeApi({"/api/v1/config/host": config})

        with mock.patch.object(
            media_provision, "PROWLARR_PROXY_HOST", "media-vpn-proxy"
        ):
            media_provision.ensure_prowlarr_proxy(api)

        self.assertEqual(api.puts, [])

    def test_compose_provisioning_does_not_enable_k3s_proxy(self):
        api = FakeApi({})

        with mock.patch.object(media_provision, "PROWLARR_PROXY_HOST", None):
            media_provision.ensure_prowlarr_proxy(api)

        self.assertEqual(api.puts, [])

    def test_k3s_provisioning_enables_internal_proxy(self):
        script = K3S_PROVISION_PATH.read_text(encoding="utf-8")

        self.assertIn('export PROWLARR_PROXY_HOST="media-vpn-proxy"', script)
        self.assertIn('export PROWLARR_PROXY_PORT="8888"', script)

    def test_updates_existing_download_client_cleanup_policy(self):
        client = {
            "id": 7,
            "name": "qbittorrent",
            "removeCompleted": False,
            "removeCompletedDownloads": False,
        }
        api = FakeApi({"/api/v3/downloadclient": [client]})

        media_provision.ensure_download_client(api, "tvCategory", "tv-sonarr")

        self.assertEqual(
            api.puts,
            [("/api/v3/downloadclient/7", {
                **client,
                "removeCompleted": True,
                "removeCompletedDownloads": True,
            })],
        )

    def test_leaves_matching_download_client_unchanged(self):
        client = {
            "id": 7,
            "name": "qbittorrent",
            "removeCompleted": True,
            "removeCompletedDownloads": True,
        }
        api = FakeApi({"/api/v3/downloadclient": [client]})

        media_provision.ensure_download_client(api, "tvCategory", "tv-sonarr")

        self.assertEqual(api.puts, [])

    def test_sets_recycle_bin(self):
        config = {"id": 1, "recycleBin": ""}
        api = FakeApi({"/api/v3/config/mediamanagement": config})

        media_provision.ensure_recycle_bin(api)

        self.assertEqual(
            api.puts,
            [("/api/v3/config/mediamanagement", {
                "id": 1,
                "recycleBin": "/downloads/.recycle",
            })],
        )

    def test_recyclarr_wait_timeout_remains_within_polling_deadline(self):
        with (
            mock.patch(
                "subprocess.run",
                side_effect=subprocess.TimeoutExpired(["wait"], 30),
            ),
            mock.patch.object(media_provision.time, "time", side_effect=[0, 0, 121]),
            mock.patch.object(media_provision.time, "sleep"),
        ):
            with self.assertRaisesRegex(SystemExit, "never reported running"):
                media_provision.run_initial_recyclarr_sync()

    def test_qbittorrent_log_timeout_remains_within_polling_deadline(self):
        with (
            mock.patch(
                "subprocess.run",
                side_effect=subprocess.TimeoutExpired(["logs"], 30),
            ),
            mock.patch.object(media_provision.time, "time", side_effect=[0, 31]),
        ):
            self.assertIsNone(media_provision.qbit_temp_password_from_logs())


if __name__ == "__main__":
    unittest.main()
