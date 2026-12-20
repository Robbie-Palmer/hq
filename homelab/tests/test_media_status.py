import io
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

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

    def test_arr_queue_reads_its_key_and_queue_inside_the_pod(self):
        result = SimpleNamespace(stdout='{"records": [{"title": "Unknown"}]}')
        with patch.object(media_api.subprocess, "run", return_value=result) as run:
            records = media_api.arr_queue("sonarr", "kubectl")

        self.assertEqual(records, [{"title": "Unknown"}])
        command = run.call_args.args[0]
        self.assertIn("exec", command)
        self.assertIn("deployment/sonarr", command)
        self.assertNotIn("port-forward", command)
        script = command[-4]
        self.assertIn("/config/config.xml", script)
        self.assertIn("X-Api-Key: $api_key", script)
        self.assertIn("includeUnknownSeriesItems", command)

    def test_fetch_pipeline_reuses_one_kubectl_binary(self):
        with (
            patch.object(media_status, "find_kubectl", return_value="kubectl"),
            patch.object(media_status, "qb_torrents", return_value=["torrent"]) as qb,
            patch.object(media_status, "arr_queue", side_effect=[["movie"], ["episode"]]) as arr,
        ):
            result = media_status.fetch_pipeline()

        self.assertEqual(result, (["torrent"], ["movie"], ["episode"]))
        qb.assert_called_once_with("kubectl")
        self.assertEqual(arr.call_args_list[0].args, ("radarr", "kubectl"))
        self.assertEqual(arr.call_args_list[1].args, ("sonarr", "kubectl"))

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
        queues = (
            [{"status": "downloading", "title": "Film"}],
            [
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
        )

        output = io.StringIO()
        with (
            patch.object(media_status, "fetch_pipeline", return_value=(torrents, *queues)),
            patch.object(media_status, "load_state", return_value={}),
            patch.object(media_status.time, "time", return_value=10_000),
            patch.object(media_status.time, "strftime", return_value="2026-12-19 22:00:00"),
            patch("sys.stdout", output),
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
