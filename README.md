# PR to Prod

See which pull requests are blocked, which have reached production, and how long deployment took after merge. This read-only dashboard combines GitHub reviews, CI checks and deployment records for one repository.

![PR to Prod terminal showing a failed check, a deployment in progress, a failed deployment and a successful release](docs/terminal.jpg)

*In the demo, PR #426 passed CI but failed during deployment. PR #425 reached production seven minutes after merge.*

<details>
<summary>See deployment outcomes and latency percentiles</summary>

![Release statistics for nine merged PRs with six confirmed deployments](docs/release.jpg)

</details>

## Try the demo

[Download the project ZIP](https://github.com/crackerPioneer/pr-to-prod/archive/refs/heads/main.zip), unzip it and double-click `index.html`. The sample runs offline in English or Chinese without a GitHub account. Select **Needs attention** to find failures or open a row to inspect the timeline.

Press `/` to focus the dashboard prompt. Type `/ci` to inspect checks, `/release --stats` to see deployment timing, or `/global` to return to the overview. Try `/find 425` and `/clear`. The prompt only controls this page and has no access to a system shell.

The global, CI and release views each have a progress tab and a statistics tab. The status line summarizes the full snapshot. Search and status filters narrow the output below it. Timing percentiles use linear interpolation between ordered samples.

## Use your own repository

Run the commands below from the project directory. You need Python 3.9 or newer and the GitHub CLI (`gh`) signed in to GitHub.com. Check your account with `gh auth status`. Replace `owner/repo` and `production` with your repository and exact environment name.

### Watch for changes

```sh
python3 watch.py owner/repo --environment production --limit 30 --interval 300 --port 8786
```

Open [http://127.0.0.1:8786/](http://127.0.0.1:8786/). The first refresh starts immediately. Each attempt finishes before the 300-second wait begins. Press Ctrl+C to stop.

The server keeps its snapshot in memory. Until the first successful read, the snapshot endpoint returns HTTP 503. If a later PR query fails, the dashboard keeps the previous snapshot and shows a warning. A partial deployment read updates PRs but leaves missing evidence unconfirmed.

### Save a snapshot for offline use

```sh
python3 collect.py owner/repo --environment production --limit 30
```

The collector writes `snapshot.json` beside the script. Use `--output report.json` to choose another file. A failed PR query leaves the previous file intact. Double-click `index.html`, select **Import JSON**, and choose your file. To update this view, collect and import a fresh snapshot.

## How to read the results

- **Scope** includes the most recently updated open and merged PRs. The default limit is 30 and the allowed range is 1–100. Merge queue positions are omitted.
- **Checks** describe the PR head commit. Counts cover up to 100 check runs and status contexts per PR. Skipped and neutral checks are counted with passed checks. Missing or incomplete data can leave the result unknown.
- **Deployed** requires a GitHub deployment in the selected environment for the exact merge SHA, created at or after merge, with a successful status. The earliest qualifying success in the sample counts even if a later deployment supersedes it.
- **Median time after merge** measures elapsed time from merge to that first confirmed success. Only PRs with confirmed deployments contribute.
- **Unconfirmed** can mean missing permissions, a deployment under another SHA, or a release outside the sample. The collector reads up to 100 recent deployments and 100 statuses per matching deployment. A PR can reach production through a later commit without an exact match.

## Access and privacy

Both Python commands make read-only GitHub API requests through `gh`. Your account needs read access to the repository's pull requests, checks, commit statuses and deployments for complete results. A shorter watch interval increases API usage.

Watch mode listens only on `127.0.0.1` and serves the dashboard files and in-memory snapshot. Other processes on the same computer can read the endpoint. Imported JSON stays in the browser. Keep saved snapshots private because they can contain PR titles, authors, branches and commit identifiers.

## Tests

The Python tests mock GitHub and exercise the server over loopback. The model and statistics tests require Node.js 18 or newer. Neither suite needs a GitHub account.

```sh
python3 -B -m unittest test_collect test_watch
node --test test_model.cjs test_stats.cjs
```
