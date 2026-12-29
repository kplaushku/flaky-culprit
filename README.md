# flaky-culprit

[![CI](https://github.com/kplaushku/flaky-culprit/actions/workflows/ci.yml/badge.svg)](https://github.com/kplaushku/flaky-culprit/actions/workflows/ci.yml)

Finds the commit that made a test flaky. It works like `git bisect`, but for tests that fail only sometimes.

`git bisect` trusts a single result: if the test passes by chance, the commit is marked as good and never tested again.
flaky-culprit keeps a probability for every commit, updates it after each run and stops when one commit reaches the
requested confidence. To save time it chooses the next commit by the information gained per second, including the time
for checkout and setup.

```console
$ flaky-culprit --good c1addb8 --setup 'npm ci --offline' --test 'node --test'
...
124d458 made the test flaky, with probability 97.0%.
Since then it fails about 28% of the time. 66 runs in 7.6s, 7 setups in 1.6s.

  commit       failed  probability
  00cc977     0 of 12         0.0%  Updates the body to edition 21
  55e00ca     not run         0.2%  Updates the header to edition 22
  9d4bb4a     not run         0.2%  Updates the body to edition 23
  892c8b3     not run         0.2%  Updates the header to edition 24
  ca1d8ef     0 of 11         0.2%  Updates the body to edition 25
  aabf7b4     0 of 19         1.0%  Updates the header to edition 26
> 124d458      2 of 2        97.0%  Fetches the parts in parallel
  7ac95ce      1 of 8         0.0%  Updates the header to edition 30
  01bbef7      1 of 5         0.0%  Updates the body to edition 35
  0fe2115      3 of 9         0.0%  Updates the header to edition 40
```

## Quick start

Requires git and Node 22.18 or later, on Linux or macOS. There are no other dependencies.

```sh
npx github:kplaushku/flaky-culprit --good v1.4.0 --setup 'npm ci' --test 'npx vitest run test/upload.test.ts'
```

The example above comes from a generated repository with 40 commits and a race condition in one of them:

```sh
git clone https://github.com/kplaushku/flaky-culprit
cd flaky-culprit
npm ci
npm run demo
```

## Usage

| Option                | Description                                                                            |
| --------------------- | -------------------------------------------------------------------------------------- |
| `--good <rev>`        | Commit where the test was not flaky yet                                                |
| `--bad <rev>`         | Commit where it fails sometimes, default `HEAD`                                        |
| `--test <command>`    | Runs the test. Exit code 0 is a pass, 125 skips the commit, anything else is a failure |
| `--setup <command>`   | Prepares a fresh checkout                                                              |
| `--confidence <p>`    | Stops at this probability, default 0.95                                                |
| `--max-runs <n>`      | Maximum number of runs, default 1000                                                   |
| `--timeout <seconds>` | A longer run counts as a failure                                                       |
| `--background <rate>` | Failure rate before the change, default 0.002                                          |
| `--json`              | Prints the result as JSON                                                              |

The exit code is 0 if a commit was found, 1 for errors, 2 for wrong usage and 3 if no commit reached the confidence.

- If the test is newer than the good commit, start the command with `test -f test/upload.test.ts || exit 125;`.
- Disable cached results, for example with `go test -count=1`.
- Untracked files are not in the worktrees. Copy them in the setup: `--setup "cp $PWD/.env . && npm ci"`.

## How it works

The model assumes one culprit. After it the test fails at a constant, unknown rate, before it once in 500 runs. Each
result updates the probabilities of the commits and of the failure rate ([src/model.ts](src/model.ts)).

The search starts at the bad commit until the test has failed three times. Then it chooses the visit with the most
expected information per second, where a visit is the setup, if needed, and a number of runs
([src/planner.ts](src/planner.ts)).

Commits are tested in temporary git worktrees outside the repository. The last three are kept, all are removed at the end.

The design decisions are in [docs/decisions](docs/decisions).

## Benchmark

`npm run bench` simulates searches over 100 commits. A run takes 5 seconds and a setup 50. `right` is the share of
searches that found the culprit, `min` the average time in minutes, over 1,000 searches each:

```
Setup 50 s                              fails 1 in 2    fails 1 in 5   fails 1 in 10   fails 1 in 20
                                        right    min    right    min    right    min    right    min
git bisect                              15.6%    6.1     3.5%    6.3     2.0%    6.4     1.4%    6.4
bisect, 10 runs per step                99.7%    9.0    69.7%    9.3    29.3%    9.6    10.5%   10.4
bisect, 100 runs per step              100.0%   35.4   100.0%   36.2   100.0%   37.5    98.6%   40.1
bisect, N from the measured rate        96.4%   10.9    96.5%   18.6    94.8%   30.6    93.4%   56.0
bisect, best N in hindsight             99.2%    8.5    97.9%   13.0    97.3%   20.7    95.6%   34.8
information per run                     97.8%   18.0    96.7%   39.7    96.4%   65.8    95.7%  106.9
information per second, single runs     97.7%   11.1    97.1%   18.5    96.8%   31.7    88.2%   55.4
flaky-culprit                           98.4%   10.2    97.2%   16.2    96.7%   25.2    95.3%   45.0
```

Compared with a bisection that measures the failure rate first (fourth row), it is right more often and takes 6 to 20%
less time. With setups of 5 minutes the times are within 5% of each other. A bisection with the best number of runs is
faster, but that number is not known in advance.

`npm run bench:race` searches repositories with a real race condition in file reads. 287 of 300 searches found the
culprit, with an average stated probability of 95.9%.

## Limitations

- Assumes one culprit and a constant failure rate.
- Failures with other causes reduce the accuracy. At 1 in 100 runs only 66% of the results are right, unless
  `--background 0.01` is set.
- Rare failures need many runs: about 450 for 1 in 20. For 1 in 50 only 27% of the searches finish within 1,000 runs, and
  85% of those are right.
- A commit whose setup fails is skipped.
- Follows the first parents of merges, so the result can be a merge commit.
- One test at a time. An interrupted search cannot be resumed.
- After `kill -9` the worktrees remain. Delete `flaky-culprit-*` in the temporary directory and run `git worktree prune`.

## Development

`npm test` runs the tests, `npm run check` the linter and the type checker.

## Related projects

- [git_bayesect](https://github.com/hauntsaninja/git_bayesect) also learns the failure rate before the change and can
  resume a search. It does not consider the setup time.
- [psect](https://github.com/skurella/psect) and [cortex9-flaky-bisect](https://github.com/federiconbaez/cortex9-flaky-bisect)
  choose commits by information per run.
- [Flake Aware Culprit Finding](https://research.google/pubs/flake-aware-culprit-finding/) (Google, ICST 2023) handles
  the opposite case, a commit that breaks a flaky test permanently.

## License

[MIT](LICENSE)
