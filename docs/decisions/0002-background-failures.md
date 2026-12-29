# 2. Allow for unrelated failures

## Context

The simplest model says that the test never fails before the culprit. Then a failure at a commit proves that the culprit
is that commit or an earlier one, and only passes need statistics. One failure settles its side of the history for good.

Tests also fail because the machine was busy, a port was taken or a download timed out.

## Decision

A run at a commit before the culprit fails with a small, known background rate. The default is 0.002, once in 500 runs.
`--background` changes it, for example to 0.05 for a test that failed 1 time in 20 even before it got worse.

## Default value

`npm run bench`, setups of 50 s, a test that fails 1 time in 10 from the culprit on. The columns say how often it really
fails before the culprit, and each cell how often the answer was right and how many minutes it took:

| Assumed background |       never |   1 in 1000 |    1 in 200 |    1 in 100 |
| ------------------ | ----------: | ----------: | ----------: | ----------: |
| 0                  | 96.3%, 24.2 | 84.6%, 25.1 | 47.9%, 29.4 | 28.1%, 34.8 |
| 0.002, the default | 96.7%, 25.2 | 96.5%, 26.3 | 91.6%, 32.8 | 66.0%, 45.3 |
| 0.01               | 96.9%, 30.1 | 97.1%, 30.5 | 97.4%, 33.0 | 95.9%, 37.2 |

When the test never fails before the culprit, assuming 0.002 costs 4% more time than assuming nothing. Assuming 0.01
costs 24% more, and the rarer the failure is, the more it costs, because a single failure says little when the two rates
are close.

## Consequences

The stated confidence is honest only while the real background rate is not much higher than the assumed one, and the
tool cannot notice when it is.

## Alternatives considered

A background rate of zero, for the reason in the table.

Learning the rate from the runs, as [git_bayesect](https://github.com/hauntsaninja/git_bayesect) does. That is the
better choice for a test that was flaky all along and got worse, because nobody has to know by how much. It has to spend
runs on the good side to learn the rate, and for a test that used to be reliable the answer is known beforehand.
