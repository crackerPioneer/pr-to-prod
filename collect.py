#!/usr/bin/env python3
"""Write a local PR snapshot using the signed-in GitHub CLI. Python 3.9+."""

import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
import re
import subprocess
import sys
import tempfile


QUERY = """
query($owner: String!, $name: String!, $limit: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequests(first: $limit, states: [OPEN, MERGED],
                 orderBy: {field: UPDATED_AT, direction: DESC}) {
      nodes {
        number title url state createdAt updatedAt mergedAt isDraft
        author { login }
        headRefName headRefOid mergeCommit { oid } reviewDecision
        commits(last: 1) {
          nodes { commit { oid statusCheckRollup {
            state
            contexts(first: 100) {
              totalCount
              nodes {
                ... on CheckRun { status conclusion }
                ... on StatusContext { state }
              }
            }
          } } }
        }
      }
    }
  }
}
"""


class GitHubError(RuntimeError):
    pass


def github(endpoint, *args):
    command = ["gh", "api", "--hostname", "github.com", endpoint, *args]
    try:
        result = subprocess.run(command, capture_output=True, encoding="utf-8",
                                check=True, timeout=30)
        return json.loads(result.stdout)
    except FileNotFoundError:
        raise GitHubError("Install the GitHub CLI (gh) and sign in to github.com.")
    except subprocess.TimeoutExpired:
        raise GitHubError("GitHub request timed out.")
    except subprocess.CalledProcessError as exc:
        code = re.search(r"HTTP \d{3}", exc.stderr or "")
        detail = f" ({code.group()})" if code else ""
        raise GitHubError(f"GitHub request failed{detail}. Check gh auth status and repository access.")
    except ValueError:
        raise GitHubError("GitHub returned invalid JSON.")


def checks(pr, warnings):
    summary = dict(state="UNKNOWN", passed=0, failed=0, pending=0, total=0)
    commits = (pr.get("commits") or {}).get("nodes") or []
    head = (commits[-1] or {}).get("commit") if commits else None
    if not head or not head.get("oid") or head["oid"] != pr.get("headRefOid"):
        warnings.append(f"PR #{pr['number']} head checks unavailable.")
        return summary
    rollup = head.get("statusCheckRollup") or {}
    contexts = rollup.get("contexts") or {}
    items = contexts.get("nodes") or []
    summary["total"] = contexts.get("totalCount", len(items))
    for item in items:
        item = item or {}
        state = item.get("state") or (item.get("conclusion") if item.get("status") == "COMPLETED"
                                      else item.get("status"))
        if state in ("SUCCESS", "SKIPPED", "NEUTRAL"):
            summary["passed"] += 1
        elif state in ("ERROR", "FAILURE", "CANCELLED", "TIMED_OUT", "STARTUP_FAILURE",
                       "STALE", "ACTION_REQUIRED"):
            summary["failed"] += 1
        elif state in ("PENDING", "EXPECTED", "QUEUED", "WAITING", "REQUESTED", "IN_PROGRESS"):
            summary["pending"] += 1
    known = summary["passed"] + summary["failed"] + summary["pending"]
    if known != summary["total"]:
        warnings.append(f"PR #{pr['number']} has incomplete check counts.")
    if summary["failed"] or rollup.get("state") in ("FAILURE", "ERROR"):
        summary["state"] = "FAILING"
    elif summary["pending"] or rollup.get("state") in ("PENDING", "EXPECTED"):
        summary["state"] = "PENDING"
    elif known and known == summary["total"] and rollup.get("state") == "SUCCESS":
        summary["state"] = "PASSING"
    return summary


def timestamp(value):
    if isinstance(value, str):
        try:
            instant = datetime.fromisoformat(value.replace("Z", "+00:00"))
            if instant.tzinfo is not None:
                return instant
        except ValueError:
            pass
    return None


def get_page(path, warnings, **params):
    try:
        args = ["--method", "GET", "-f", "per_page=100"]
        for key, value in params.items():
            args.extend(["-f", f"{key}={value}"])
        page = github(path, *args)
        if not isinstance(page, list) or any(not isinstance(row, dict) for row in page):
            raise GitHubError("Expected a list.")
        if len(page) == 100:
            warnings.append(f"Only the latest 100 entries for {path} were examined.")
        return page
    except GitHubError as exc:
        warnings.append(f"Unavailable {path}. {exc}")
        return []


def add_deployments(repo, environment, prs, warnings):
    by_sha = {}
    for pr in prs:
        if pr["state"] == "MERGED":
            if pr["mergeSha"] and timestamp(pr["mergedAt"]):
                by_sha.setdefault(pr["mergeSha"], []).append(pr)
            else:
                warnings.append(f"PR #{pr['number']} is missing merge data.")
    if not by_sha:
        return
    path = f"repos/{repo}/deployments"
    evidence = {}
    for deployment in get_page(path, warnings, environment=environment):
        matches = by_sha.get(deployment.get("sha"))
        if not matches or deployment.get("environment") != environment:
            continue
        created = timestamp(deployment.get("created_at"))
        identifier = deployment.get("id")
        if not created or type(identifier) is not int or identifier <= 0:
            warnings.append("Ignored a matching deployment with missing time or ID.")
            continue
        eligible = [pr for pr in matches if timestamp(pr["mergedAt"]) <= created]
        if not eligible:
            continue
        for status in get_page(f"{path}/{identifier}/statuses", warnings):
            when = timestamp(status.get("created_at"))
            if not when:
                warnings.append(f"Ignored a status without a valid time for deployment {identifier}.")
                continue
            if when < created or status.get("environment", environment) != environment:
                continue
            state = {"success": "DEPLOYED", "failure": "FAILED", "error": "FAILED",
                     "pending": "PENDING", "queued": "PENDING", "in_progress": "PENDING"
                     }.get(status.get("state"), "UNKNOWN")
            for pr in eligible:
                # Retain the earliest verified arrival, otherwise show the latest attempt.
                current = evidence.get(pr["number"])
                if current:
                    prior, time = current
                    if prior == "DEPLOYED" and (state != prior or when >= time):
                        continue
                    if prior != "DEPLOYED" and state != "DEPLOYED" and when <= time:
                        continue
                evidence[pr["number"]] = state, when
                pr["deployment"].update(state=state,
                                        deployedAt=status["created_at"] if state == "DEPLOYED" else None)


def collect(repo, environment, limit):
    owner, name = repo.split("/")
    response = github("graphql", "-f", f"query={QUERY}", "-f", f"owner={owner}",
                      "-f", f"name={name}", "-F", f"limit={limit}")
    if not isinstance(response, dict) or response.get("errors"):
        raise GitHubError("Could not read pull requests. Check repository access.")
    repository = (response.get("data") or {}).get("repository") or {}
    nodes = (repository.get("pullRequests") or {}).get("nodes")
    if not isinstance(nodes, list):
        raise GitHubError("Missing pull request data. Check repository access.")
    prs, warnings = [], []
    for item in nodes:
        pr = {key: item[key] for key in ("number", "title", "url", "state", "createdAt",
                                          "updatedAt", "isDraft")}
        merged = pr["state"] == "MERGED"
        pr.update(author=(item.get("author") or {}).get("login"), branch=item.get("headRefName"),
                  mergedAt=item.get("mergedAt"), headSha=item.get("headRefOid"),
                  mergeSha=(item.get("mergeCommit") or {}).get("oid") if merged else None,
                  reviewDecision=item.get("reviewDecision"), checks=checks(item, warnings),
                  deployment=dict(state="UNKNOWN" if merged else "NOT_MERGED", deployedAt=None, url=None))
        prs.append(pr)
    add_deployments(repo, environment, prs, warnings)
    now = datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")
    return dict(version=1, repository=repo, environment=environment, generatedAt=now,
                warnings=warnings, pullRequests=prs)


def parse_source_args(parser, argv=None):
    parser.add_argument("repository", help="GitHub.com owner/repo")
    parser.add_argument("--environment", default="production")
    parser.add_argument("--limit", type=int, default=30, help="1–100 PRs, newest updates first")
    args = parser.parse_args(argv)
    if (not re.fullmatch(r"[A-Za-z0-9_-]+/[A-Za-z0-9_.-]+", args.repository)
            or args.repository.split("/")[1] in (".", "..")):
        parser.error("expected owner/repo")
    if not 1 <= args.limit <= 100 or not args.environment.strip():
        parser.error("use a limit of 1–100 and a nonempty environment")
    return args


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("-o", "--output", type=Path, default=Path(__file__).with_name("snapshot.json"))
    args = parse_source_args(parser, argv)
    if args.output.suffix.lower() != ".json":
        parser.error("output must be a .json file")
    try:
        snapshot = collect(args.repository, args.environment, args.limit)
        with tempfile.TemporaryDirectory(dir=args.output.parent) as directory:
            temporary = Path(directory) / "snapshot.json"
            temporary.write_text(json.dumps(snapshot, indent=2, ensure_ascii=False) + "\n",
                                 encoding="utf-8")
            temporary.chmod(0o600)
            temporary.replace(args.output)
    except (GitHubError, OSError, ValueError, TypeError, KeyError, AttributeError) as exc:
        print(f"Could not write snapshot. {exc}", file=sys.stderr)
        return 1
    for warning in snapshot["warnings"]:
        print(f"Warning: {warning}", file=sys.stderr)
    print(f"Wrote {len(snapshot['pullRequests'])} pull requests to {args.output}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
