---
name: project-goals
description: How Agent Space measures success, for the whole project and each part of it. Use when you set priorities, ask whether a change helped, or judge whether an idea is worth building.
---

# Project goals

A person with several coding subscriptions gets more correct work done per hour of their own attention than with one agent in stock T3 Code, and nothing stock T3 Code does well gets worse.

| Part     | Measure                                                      | Target                                               |
| -------- | ------------------------------------------------------------ | ---------------------------------------------------- |
| Swarm    | Tasks solved against one stock agent, in `evals/benchmark`   | More solved over 20 or more pairs, at most 2x tokens |
| Workers  | Workers that report `[done]` or `[blocked]`                  | All                                                  |
| Stock T3 | Upstream's own tests and `apps/server/src/sessionSync` tests | All pass, with upstream's tests unedited             |
| Sync     | Files that conflict with upstream's `main`                   | Under 10                                             |
| Releases | Released commits that also have a successful `ci.yml` run    | All                                                  |

Before you start, name the row the work should move. Report its number before and after. If a number moves and you cannot say why, find out before you claim it.

These read the numbers and change nothing:

```sh
# Workers: finished, then reported
sqlite3 "file:$HOME/.t3-pm/userdata/statev2.sqlite?mode=ro" "select count(*), sum(exists(select 1 from pm_swarm_posts p where p.swarm_id = m.swarm_id and p.sender = m.name and (p.text like '%[done]%' or p.text like '%[blocked]%'))) from pm_swarm_members m where state != 'working'"
# Sync: conflicting files
git fetch --no-tags https://github.com/pingdotgg/t3code main
git merge-tree --write-tree --name-only --no-messages HEAD FETCH_HEAD | tail -n +2 | grep -c .
# Releases: compare the commits in the two lists
gh run list -w fork-mac-release.yml -b pm -s success --json headSha -q '.[].headSha'
gh run list -w ci.yml -b pm -s success --json headSha -q '.[].headSha'
```
