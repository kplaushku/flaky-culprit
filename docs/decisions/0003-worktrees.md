# 3. Temporary worktrees

## Context

A search sets up eight or nine commits on average and goes back to some of them. It has to do that without disturbing
the checkout of the user, who may want to keep working in the meantime.

## Decision

Every commit gets a new `git worktree` in the temporary directory of the system and runs the setup command there once.
The three used last are kept. When a fourth is needed, the one that was used least recently is deleted.

They are outside the repository because of how dependencies are found. Node looks for `node_modules` in every parent
directory, so a worktree under `.git/` or next to the sources finds the dependencies of the current checkout, and a
commit that lacks one passes with a version it never had.

They are new because files left by another commit (build output, caches, a database) can make a test fail or pass for
the wrong reason, and such a failure looks exactly like the one this search is about.

## Consequences

Each commit pays for a complete setup. Files that git does not track, like `.env`, are missing and have to be copied by
the setup command. The disk has to hold three checkouts with their dependencies.

## Alternatives considered

Checking commits out in the working copy, as `git bisect` does. It is simple and incremental builds are fast, but nobody
can work there during a search that may take an hour.

One worktree that moves from commit to commit. If it keeps the ignored files, the setup is faster but the result depends
on the order of the visits. If it does not, it is the first row of this table, `npm run bench` with setups of 50 s and
runs of 5 s:

| Worktrees kept | Minutes, fails 1 in 5 | Minutes, fails 1 in 10 |
| -------------- | --------------------: | ---------------------: |
| 1              |                  17.1 |                   26.8 |
| 2              |                  16.4 |                   25.6 |
| 3              |                  16.2 |                   25.2 |
| all            |                  15.9 |                   25.1 |

Two would do almost as well, and more than three change little.
