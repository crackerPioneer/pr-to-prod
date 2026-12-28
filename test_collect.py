"""Run offline with python3 -m unittest test_collect."""
import contextlib
import io
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import collect


def at(second):
    return f"2025-01-01T00:00:{second:02d}Z"


def pull(merged=True, items=None, state="SUCCESS"):
    contexts = items if items is not None else [{"state": "SUCCESS"}]
    rollup = {"state": state, "contexts": {"totalCount": len(contexts), "nodes": contexts}}
    return {
        "number": 7, "title": "Example", "url": "https://github.com/example/demo/pull/7",
        "state": "MERGED" if merged else "OPEN", "createdAt": at(0), "updatedAt": at(9),
        "mergedAt": at(3) if merged else None, "isDraft": False, "author": None,
        "headRefName": "topic", "headRefOid": "head", "mergeCommit": {"oid": "merge"},
        "commits": {"nodes": [{"commit": {"oid": "head", "statusCheckRollup": rollup}}]},
    }


def graph(*prs):
    return {"data": {"repository": {"pullRequests": {"nodes": list(prs)}}}}


def deployment(identifier=1, sha="merge", env="production", second=4):
    return {"id": identifier, "sha": sha, "environment": env, "created_at": at(second)}


def status(state, second, **kwargs):
    return {"state": state, "created_at": at(second), **kwargs}


class CollectorTests(unittest.TestCase):
    def setUp(self):
        api = patch("collect.github")
        self.github = api.start()
        self.addCleanup(api.stop)

    def fetch(self, *results):
        self.github.side_effect = results
        return collect.collect("example/demo", "production", 30)

    def test_open_ignores_test_merge_commit_and_skips_deployments(self):
        snapshot = self.fetch(graph(pull(False)))
        pr = snapshot["pullRequests"][0]
        self.assertIsNone(pr["mergeSha"])
        self.assertIsNone(pr["author"])
        self.assertEqual(pr["deployment"]["state"], "NOT_MERGED")
        self.assertEqual(pr["checks"]["state"], "PASSING")
        self.assertEqual(self.github.call_count, 1)
        self.assertIn("limit=30", self.github.call_args.args)

    def test_mixed_checks_and_stale_head(self):
        items = [{"status": "COMPLETED", "conclusion": "NEUTRAL"}, {"state": "PENDING"},
                 {"status": "COMPLETED", "conclusion": "CANCELLED"}, {"state": "SUCCESS"}]
        pr = pull(False, items, "FAILURE")
        self.assertEqual(collect.checks(pr, []), dict(state="FAILING", passed=2, failed=1,
                                                       pending=1, total=4))
        pr["headRefOid"] = "new"
        self.assertEqual(collect.checks(pr, [])["state"], "UNKNOWN")
        self.assertEqual(collect.checks(pull(False, []), [])["state"], "UNKNOWN")
        self.assertEqual(collect.checks(pull(False, [{"status": "QUEUED"}]), [])["state"], "PENDING")

    def test_truncated_checks_never_infer_passing(self):
        pr = pull(False)
        pr["commits"]["nodes"][0]["commit"]["statusCheckRollup"]["contexts"]["totalCount"] = 101
        snapshot = self.fetch(graph(pr))
        self.assertEqual(snapshot["pullRequests"][0]["checks"]["state"], "UNKNOWN")
        self.assertTrue(snapshot["warnings"])

    def test_rejects_head_sha_wrong_environment_old_deployment_and_stale_status(self):
        deps = [deployment(1, "head"), deployment(2, env="staging"),
                deployment(3, second=2), deployment(4)]
        statuses = [status("success", 1), status("success", 6, environment="staging")]
        snapshot = self.fetch(graph(pull()), deps, statuses)
        self.assertEqual(snapshot["pullRequests"][0]["deployment"]["state"], "UNKNOWN")
        self.assertEqual(self.github.call_count, 3)
        self.assertIn("environment=production", self.github.call_args_list[1].args)
        self.assertEqual(self.github.call_args.args[0], "repos/example/demo/deployments/4/statuses")

    def test_first_success_survives_retries_and_inactivation(self):
        url = "https://github.com/example/demo/actions/runs/12"
        snapshot = self.fetch(graph(pull()), [deployment(2), deployment(1)],
                              [status("success", 9), status("failure", 8)],
                              [status("inactive", 7), status("success", 5, log_url=url)])
        self.assertEqual(snapshot["pullRequests"][0]["deployment"],
                         dict(state="DEPLOYED", deployedAt=at(5), url=None))

    def test_latest_status_without_success(self):
        for state, expected in [("error", "FAILED"), ("in_progress", "PENDING"),
                                ("inactive", "UNKNOWN")]:
            with self.subTest(state=state):
                snapshot = self.fetch(graph(pull()), [deployment()],
                                      [status(state, 9, target_url="javascript:void(0)"),
                                       status("failure", 5)])
                self.assertEqual(snapshot["pullRequests"][0]["deployment"],
                                 dict(state=expected, deployedAt=None, url=None))

    def test_missing_deployment_permissions_do_not_claim_success(self):
        denied = collect.GitHubError("HTTP 403")
        for responses in [(denied,), ([deployment()], denied)]:
            snapshot = self.fetch(graph(pull()), *responses)
            self.assertEqual(snapshot["pullRequests"][0]["deployment"]["state"], "UNKNOWN")
            self.assertIn("HTTP 403", snapshot["warnings"][0])

    def test_bad_timestamp_and_broken_status_link(self):
        statuses = [{"state": "success", "created_at": "bad"},
                    status("failure", 6, log_url="https://[")]
        snapshot = self.fetch(graph(pull()), [deployment()], statuses)
        self.assertEqual(snapshot["pullRequests"][0]["deployment"],
                         dict(state="FAILED", deployedAt=None, url=None))
        self.assertTrue(snapshot["warnings"])

    def test_missing_merge_data_is_not_inferred_from_head(self):
        pr = pull()
        pr["mergeCommit"] = None
        snapshot = self.fetch(graph(pr))
        self.assertEqual(snapshot["pullRequests"][0]["deployment"]["state"], "UNKNOWN")
        self.assertTrue(snapshot["warnings"])
        self.github.assert_called_once()

    def test_cli_preserves_snapshot_on_failure_and_writes_json_on_success(self):
        with tempfile.TemporaryDirectory() as directory, contextlib.redirect_stderr(io.StringIO()), \
                contextlib.redirect_stdout(io.StringIO()):
            path = Path(directory) / "output.json"
            args = ["example/demo", "--output", str(path), "--environment", "QA", "--limit", "1"]
            path.write_text("previous")
            self.github.side_effect = [{"errors": [{"message": "denied"}]}, graph(pull(False))]
            self.assertEqual(collect.main(args), 1)
            self.assertEqual(path.read_text(), "previous")
            self.assertEqual(collect.main(args), 0)
            snapshot = json.loads(path.read_text())
            self.assertEqual(snapshot["environment"], "QA")
            self.assertEqual(snapshot["version"], 1)
            self.assertIn("limit=1", self.github.call_args.args)

    def test_bad_input_never_calls_github(self):
        for args in [["../repo"], ["a/b", "--limit", "101"], ["a/b", "-o", "bad.html"]]:
            with self.assertRaises(SystemExit), contextlib.redirect_stderr(io.StringIO()):
                collect.main(args)
        self.github.assert_not_called()


class GitHubTests(unittest.TestCase):
    @patch("collect.subprocess.run")
    def test_invalid_json(self, run):
        run.return_value.stdout = "<html>"
        with self.assertRaises(collect.GitHubError):
            collect.github("graphql")

    @patch("collect.subprocess.run")
    def test_cli_errors(self, run):
        for cause in [FileNotFoundError(), subprocess.TimeoutExpired("gh", 30),
                      subprocess.CalledProcessError(1, "gh", stderr="HTTP 401")]:
            run.side_effect = cause
            with self.assertRaises(collect.GitHubError):
                collect.github("graphql")


if __name__ == "__main__":
    unittest.main()
