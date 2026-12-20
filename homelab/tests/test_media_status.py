import contextlib
import io
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

OVERLAY_DIR = Path(__file__).parent.parent / "k3s/overlays/home-media"
sys.path.insert(0, str(OVERLAY_DIR))

import media_status  # noqa: E402
import media_api  # noqa: E402


class MediaStatusTest(unittest.TestCase):
    def test_qb_torrents_reads_inside_the_pod_without_a_local_listener(self):
        result = SimpleNamespace(stdout='[{"name": "torrent"}]')
        with patch.object(media_api.subprocess, "run", return_value=result) as run:
            torrents = media_api.qb_torrents("kubectl")

        self.assertEqual(torrents, [{"name": "torrent"}])
        command = run.call_args.args[0]
        self.assertIn("exec", command)
        self.assertIn("deployment/qbittorrent", command)
        self.assertIn("http://127.0.0.1:8080/api/v2/torrents/info", command)
        self.assertNotIn("port-forward", command)

    def test_port_forward_uses_a_kubectl_allocated_loopback_port(self):
        process = MagicMock()
        with patch.object(media_api.subprocess, "Popen", return_value=process) as popen:
            media_api.PortForward("kubectl", "qb", "svc/qbittorrent", 8080)

        command = popen.call_args.args[0]
        self.assertIn("--address", command)
        self.assertIn("127.0.0.1", command)
        self.assertIn(":8080", command)
        self.assertNotIn("8080:8080", command)

    def test_connect_closes_a_forward_when_startup_fails(self):
        created = []

        class FailingForward:
            def __init__(self, *_args):
                self.closed = False
                created.append(self)

            def wait_until_ready(self):
                raise RuntimeError("not ready")

            def close(self):
                self.closed = True

        with (
            patch.object(media_api, "find_kubectl", return_value="kubectl"),
            patch.object(media_api, "PortForward", FailingForward),
            self.assertRaisesRegex(RuntimeError, "not ready"),
        ):
            with media_api.connect():
                pass

        self.assertEqual(len(created), 1)
        self.assertTrue(created[0].closed)

    def test_connect_attempts_every_forward_cleanup(self):
        closed = []

        class Forward:
            def __init__(self, _kubectl, name, _service, _port):
                self.name = name
                self.url = f"http://{name}"

            def wait_until_ready(self):
                pass

            def close(self):
                closed.append(self.name)
                if self.name == "sonarr":
                    raise RuntimeError("close failed")

        with (
            patch.object(media_api, "find_kubectl", return_value="kubectl"),
            patch.object(media_api, "PortForward", Forward),
            patch.object(media_api, "api_key", return_value="key"),
            patch.object(media_api, "direct_opener", return_value=object()),
            self.assertRaisesRegex(RuntimeError, "close failed"),
        ):
            with media_api.connect():
                pass

        self.assertCountEqual(closed, ["radarr", "sonarr"])

    def test_destination_override_requires_an_explicit_credential_source(self):
        with (
            patch.object(media_api, "KUBE_CONTEXT", "another-cluster"),
            patch.dict(media_api.os.environ, {}, clear=True),
            self.assertRaisesRegex(SystemExit, "MEDIA_DATA_PATH must be set explicitly"),
        ):
            media_api.validate_destination_credentials()

        with (
            patch.object(media_api, "KUBE_CONTEXT", "another-cluster"),
            patch.dict(
                media_api.os.environ,
                {"MEDIA_DATA_PATH": "/explicit/media/credentials"},
                clear=True,
            ),
        ):
            media_api.validate_destination_credentials()

    def test_arr_queue_includes_unknown_items_and_uses_direct_opener(self):
        opener = object()
        with patch.object(
            media_api,
            "json_request",
            return_value={"records": [{"title": "Unknown"}]},
        ) as request:
            records = media_api.arr_queue("http://sonarr", "key", "sonarr", opener)

        self.assertEqual(records, [{"title": "Unknown"}])
        url = request.call_args.args[0]
        self.assertIn("includeUnknownSeriesItems=true", url)
        self.assertIs(request.call_args.kwargs["opener"], opener)

    def test_direct_opener_disables_environment_proxies(self):
        opener = object()
        with patch.object(
            media_api.urllib.request,
            "build_opener",
            return_value=opener,
        ) as build_opener:
            self.assertIs(media_api.direct_opener(), opener)

        handler = build_opener.call_args.args[0]
        self.assertIsInstance(handler, media_api.urllib.request.ProxyHandler)
        self.assertEqual(handler.proxies, {})

    def test_human_formatters_bound_unknown_and_large_values(self):
        self.assertEqual(media_status.human_bytes(None), "?")
        self.assertEqual(media_status.human_bytes(1536), "1.5K")
        self.assertEqual(media_status.human_speed(1024 * 1024), "1.0M/s")
        self.assertEqual(media_status.human_duration(-1), "?")
        self.assertEqual(media_status.human_duration(59), "59s")
        self.assertEqual(media_status.human_duration(90), "1m")
        self.assertEqual(media_status.human_duration(3660), "1h01m")

    def test_bucket_classifies_download_pipeline_states(self):
        self.assertEqual(media_status.bucket("downloading"), "downloading")
        self.assertEqual(media_status.bucket("queuedDL"), "queued")
        self.assertEqual(media_status.bucket("stalledUP"), "seeding")
        self.assertEqual(media_status.bucket("metaDL"), "stalled")
        self.assertEqual(media_status.bucket("forcedMetaDL"), "stalled")
        self.assertEqual(media_status.bucket("error"), "failed")
        self.assertEqual(media_status.bucket("missingFiles"), "failed")
        self.assertEqual(media_status.bucket("checkingDL"), "other")

    def test_attention_flags_stalled_or_non_progressing_downloads(self):
        now = 10_000
        stalled = {
            "state": "downloading",
            "progress": 0.5,
            "downloaded": 100,
            "dlspeed": 0,
            "num_seeds": 0,
            "num_leechs": 0,
        }
        with patch.object(media_status, "STALL_SECONDS", 1800):
            previous = {"downloaded": 100, "last_progress": now - 1800}
            self.assertEqual(media_status.attention(stalled, previous, now), "no progress 30m")

            progressing = dict(stalled, downloaded=media_status.PROGRESS_BYTES + 100)
            self.assertIsNone(media_status.attention(progressing, previous, now))
            self.assertEqual(
                media_status.attention(dict(stalled, state="forcedDL"), previous, now),
                "no progress 30m",
            )
        self.assertEqual(
            media_status.attention(dict(stalled, state="stalledDL"), None, now),
            "qB stalled",
        )
        self.assertEqual(
            media_status.attention(dict(stalled, state="forcedMetaDL"), None, now),
            "qB stalled",
        )
        self.assertEqual(
            media_status.attention(dict(stalled, state="error"), None, now),
            "qB error",
        )
        self.assertEqual(
            media_status.attention(dict(stalled, state="missingFiles"), None, now),
            "missing files",
        )

    def test_status_task_forwards_the_home_kubeconfig_and_context(self):
        tasks = (Path(__file__).parent.parent / "mise.toml").read_text(encoding="utf-8")
        start = tasks.index("[tasks.media-pipeline-status]")
        end = tasks.index("[tasks.media-k3s-backup]")
        task = tasks[start:end]
        self.assertIn('KUBECONFIG="${HOME_KUBECONFIG:-$HOME/.kube/config}"', task)
        self.assertIn('HOME_KUBE_CONTEXT:-colima-homelab-k3s', task)

    def test_main_prints_read_only_pipeline_summary(self):
        services = {
            "radarr": SimpleNamespace(
                url="http://radarr",
                key="radarr-key",
                opener=object(),
            ),
            "sonarr": SimpleNamespace(
                url="http://sonarr",
                key="sonarr-key",
                opener=object(),
            ),
        }

        @contextlib.contextmanager
        def connected():
            yield services

        torrents = [
            {
                "hash": "ABC",
                "name": "Fast download",
                "state": "downloading",
                "progress": 0.25,
                "size": 2 * 1024 * 1024,
                "downloaded": 512 * 1024,
                "dlspeed": 1024 * 1024,
                "upspeed": 1024,
                "num_seeds": 4,
                "num_leechs": 2,
                "eta": 90,
            },
            {"hash": "DEF", "name": "Waiting", "state": "queuedDL", "progress": 0},
            {
                "hash": "GHI",
                "name": "Seeding",
                "state": "uploading",
                "progress": 1,
                "upspeed": 2 * 1024,
            },
            {
                "hash": "JKL",
                "name": "Broken download",
                "state": "error",
                "progress": 0.4,
            },
        ]
        queues = {
            "http://radarr": [{"status": "downloading", "title": "Film"}],
            "http://sonarr": [
                {"status": "warning", "title": "Episode", "errorMessage": "No peers"},
                {
                    "status": "downloading",
                    "trackedDownloadStatus": "warning",
                    "title": "Still downloading",
                    "statusMessages": [
                        {"title": "Tracked warning", "messages": ["Import blocked"]}
                    ],
                },
                {
                    "status": "completed",
                    "title": "Blocked import",
                    "statusMessages": [
                        {"title": "Import failed", "messages": ["No eligible files"]}
                    ],
                },
            ],
        }

        output = io.StringIO()
        with (
            patch.object(media_status, "connect", connected),
            patch.object(media_status, "qb_torrents", return_value=torrents),
            patch.object(
                media_status,
                "arr_queue",
                side_effect=lambda base, _key, _app, _opener: queues[base],
            ),
            patch.object(media_status, "load_state", return_value={}),
            patch.object(media_status.time, "time", return_value=10_000),
            patch.object(media_status.time, "strftime", return_value="2026-12-19 22:00:00"),
            contextlib.redirect_stdout(output),
        ):
            media_status.main()

        rendered = output.getvalue()
        self.assertIn("Media pipeline — 2026-12-19 22:00:00", rendered)
        self.assertIn("1 downloading | 1 queued | 0 stalled | 1 failed | 1 seeding", rendered)
        self.assertIn("down 1.0M/s | up 3.0K/s", rendered)
        self.assertIn("[qB error] Broken download", rendered)
        self.assertIn("Radarr: 1 in queue (1 downloading)", rendered)
        self.assertIn("Sonarr: [warning] Episode — No peers", rendered)
        self.assertIn(
            "Sonarr: [downloading] Still downloading — Tracked warning: Import blocked",
            rendered,
        )
        self.assertIn("Sonarr: [completed] Blocked import — Import failed: No eligible files", rendered)
        self.assertIn("Fast download", rendered)
        self.assertIn("Waiting", rendered)


if __name__ == "__main__":
    unittest.main()
