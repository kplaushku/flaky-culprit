# 1. Score visits instead of single runs

## Context

Running the test takes seconds. Preparing a commit for it (checkout, `npm ci`, build) often takes minutes, and is paid
once for any number of runs. After every run the search has to decide whether to stay at this commit or to go to another
one, and to which.

## Decision

The planner compares visits. A visit to a commit is its setup, unless it is still set up, followed by at most 1, 8 or 64
runs that stop at the first failure. For every commit and every length it computes how many bits the answer to "did any
run fail" is expected to tell about the culprit, and divides them by the seconds the visit is expected to take. The
search goes to the best commit, runs the test once and decides again, so no visit is carried out blindly.

In effect the search leaves a commit when the next run there is worth less per second than the best trip elsewhere, with
the setup included in the trip.

## Consequences

The planner looks one visit ahead. It does not know that the worktree it is about to give up will be needed two visits
later. It also expects every setup to take as long as the average of those it has seen.

The three lengths are a choice too. In a separate simulation, 400 searches per case, five or nine of them gave the same
times within 4%.

## Alternatives considered

`npm run bench`, 100 commits, setups of 50 s, runs of 5 s, a test that fails 1 time in 10:

| Next commit chosen by             | Right | Setups | Runs | Minutes |
| --------------------------------- | ----: | -----: | ---: | ------: |
| information per second of a visit | 96.7% |    8.6 |  216 |    25.2 |
| information per second of one run | 96.8% |    8.1 |  299 |    31.7 |
| information per run               | 96.4% |   58.3 |  207 |    65.8 |

Other Bayesian bisect tools choose by information per run. It is the right rule when a setup costs nothing.
When a setup takes ten times as long as a run, the search still hops between commits as if it were free. Keeping a
worktree for every commit does not make up for it: the time only falls to 46.5 minutes.

Information per second of a single run is the obvious formula, and [psect](https://github.com/skurella/psect) proposes
it in its README under future work. It divides the setup by one run, so every other commit looks expensive, and the
search stays where it is long after it stopped learning. The more a setup costs, the worse it gets. With setups of 300 s
and a test that fails 1 time in 20, 28% of the searches end at the limit of 1000 runs or with a wrong answer.

Planning two visits ahead would multiply the work of a decision by the number of commits. It has not been
tried.
