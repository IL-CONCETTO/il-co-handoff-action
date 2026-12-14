# IL Co handoff — GitHub Action

When a pull request changes hands, this action comments a cited handoff on it: the decision and why, the evidence, what is uncertain, who owns the next step, and how to check it is done. Whatever the pull request doesn't say is marked **Unknown**.

It calls IL Co's public, no-sign-in tool (the same one behind [ilco.ilconcetto.org/try](https://ilco.ilconcetto.org/try)). It reads only the pull request on github.com, stores nothing, and uses no AI model.

- **Public repositories only.** The public tool refuses private ones, and the action skips them. Private repositories need IL Co itself: [start free](https://ilco.ilconcetto.org/register).
- **One comment per pull request.** Later runs edit that comment instead of adding new ones.
- **Never blocks a merge.** If IL Co is busy (rate limited) or can't be reached, the run logs a notice and posts nothing.
- **Pings nobody.** `@mentions` quoted from the pull request are neutralised.

## Use it

Add `.github/workflows/il-co-handoff.yml`:

```yaml
name: IL Co handoff
on:
  # pull_request_target so pull requests from forks can be commented on.
  # Safe here: this workflow never checks out or runs the pull request's code.
  pull_request_target:
    types: [assigned, unassigned, review_requested]
  workflow_dispatch:
    inputs:
      pr-number:
        description: Pull request number
        required: true

permissions:
  pull-requests: write

# Assignment and review-request events can arrive together. Serialise runs for
# one pull request so two of them cannot both post a first comment.
concurrency:
  group: il-co-handoff-${{ github.event.pull_request.number || inputs.pr-number || github.run_id }}
  cancel-in-progress: false

jobs:
  handoff:
    runs-on: ubuntu-latest
    steps:
      - uses: IL-CONCETTO/il-co-handoff-action@v1
        with:
          pr-number: ${{ inputs.pr-number }}
```

To run it by hand, open **Actions → IL Co handoff → Run workflow** and enter a pull request number.

## Inputs

| Input | Default | |
|---|---|---|
| `github-token` | `${{ github.token }}` | Needs `pull-requests: write`. |
| `pr-number` | the triggering pull request | Required for `workflow_dispatch`. |
| `il-co-url` | `https://ilco.ilconcetto.org` | Change only to test another deployment. |

## Outputs

| Output | |
|---|---|
| `outcome` | `posted`, `updated`, or `skipped` (`skipped` includes rate limits, private repositories and unreachable services, none of which fail the workflow). |

## Develop

`comment.mjs` has no dependencies (Node 20+). From this directory, tests: `node --test comment.test.mjs`.

`.github/workflows/test.yml` is a manual end-to-end check for the public action repository: open **Actions → Test handoff action → Run workflow** with a test pull request number. It uses `mock-il-co.mjs`, so the run proves comment posting/editing and the `outcome` output without depending on production availability.

The "Open and share this handoff" link points at the live `/try/<owner>/<repo>/<number>` page.
