# Capacity and limits

This page tells you how much work one Seira server can do. It gives the CPU
and memory of one job, the jobs that fit on a small server, and the limits and
settings that control them. Every number comes from [Benchmarks](benchmarks.md).
The engine, the model, the task and the CPU change these numbers, so measure
your own server when you need exact values.

## Short answer

| Server | Small jobs at once that stay fast | Most at once that we measured | Memory peak that we measured |
|---|---|---|---|
| 1 vCPU | 2 to 4 (OpenCode) | 8: all passed, but each took 10 times longer than one job alone | 1.9 GB with 8 jobs |
| 2 vCPU | 4 (Claude), 8 (Codex, OpenCode) | 12: Claude and OpenCode 12/12, Codex 11/12 (one wrong sum); Claude replies took 23 s instead of 5 s | 3.6 GB with 12 Claude jobs |

- **CPU is the first limit on a small server, not memory.** One job keeps
  about half to two thirds of one core busy while it runs, with peaks to a
  full core.
- **Jobs over the limit still finish.** They wait for the CPU and take longer.
  No job failed because of the server. The jobs that failed got a wrong sum
  from the model, or the model reached its free usage limit.
- **On a Linux server the turn limit also counts memory.** It lets about one
  turn run for each 700 MB of memory: 1 turn on 1 GB, 2 on 2 GB, 5 on 4 GB,
  10 on 8 GB. Other turns wait until a turn ends. See
  [Turn limit](#turn-limit).

A "job" here is one small tool task: write a file, read it back, and reply
with one number. A long coding task or a browser task costs more.

## CPU for one job

| Engine (model) | Server CPU | CPU time for one job | Job time |
|---|---|---|---|
| OpenCode (`beam-free`) | 1 vCPU, Intel Xeon Silver 4216 | 13 to 17 s; 25 to 46 s when the engine must start first; 65 s once, probably with memory upkeep at the same time | 18 to 72 s |
| OpenCode (`beam-free`) | 2 vCPU, AMD EPYC 9754 | 4 to 9 s | 16 to 51 s |
| Claude Code (Haiku 5.5) | 2 vCPU, AMD EPYC 9754 | 3 to 5 s | 5 to 23 s |
| Codex (GPT-6 Luna) | 2 vCPU, AMD EPYC 9754 | 2 to 3 s | 11 to 16 s |

CPU time is the CPU of the server and of everything it starts: the engine, its
tool helpers and memory upkeep. The model itself runs at the provider. The
Xeon Silver 4216 at 2.10 GHz does less work per second than the EPYC 9754, so
the same job costs more CPU time there. The 2 vCPU rows come from each batch:
the mean CPU multiplied by the batch time, divided by the jobs in the batch.

### The cost after a job

A job also costs CPU after its reply:

- **The engine stays loaded.** It waits for the next message in the same
  conversation. An idle OpenCode engine keeps about 280 MB and uses a few
  percent of one core.
- **Memory upkeep reads the chat.** Two minutes after a 1:1 chat goes quiet,
  one short model call reads the new turns and files new facts. On OpenCode
  this starts a new engine process and uses up to one core for about 20 to
  30 seconds.

Two runs on 1 vCPU measured the whole cost of one `seira run` job:

| | Turn limit off (0.1.196 default) | Turn limit on (`SEIRA_TURNS_MAX_RUNNING=auto`) |
|---|---|---|
| Engine stays loaded after the job | 10 minutes | 10 minutes |
| CPU during the job | 25 s | 46 s |
| Extra CPU in the 15 minutes after the job | about 53 s | about 50 s |
| CPU for the whole job | about 78 s | about 96 s |

The turn limit did not shorten the time after a job. A job from `seira run`,
the app, the API or a chat channel counts as a person asking, so its engine
stays loaded for 10 minutes. Only work that nobody watches closes after
30 seconds (see [Turn limit](#turn-limit)). The job in the second run cost
more CPU. That is one sample, and the free model changes speed from minute to
minute.

### Jobs per hour

For work that comes one job after another, use this estimate:

```text
jobs per hour ≈ vCPU × 3600 × 0.7 ÷ CPU seconds for the whole job
```

The 0.7 keeps 30% of the CPU free for the server, the system and peaks. On
1 vCPU with OpenCode, 78 to 96 CPU seconds for the whole job give about 26 to
32 jobs per hour. Jobs in the same conversation less than 2 minutes apart
cost less: the engine is still loaded, and memory upkeep runs once after the
last job.

## Jobs at the same moment

| Jobs at once | 1 vCPU, OpenCode: last job ends after | 2 vCPU, Claude: task time p50 | 2 vCPU, Claude: CPU |
|---|---|---|---|
| 1 | 20 to 25 s | 4.9 s | 52% of 200% |
| 2 | 38 s | not measured | not measured |
| 4 | 42 s | 8.6 s | 161% |
| 8 | 201 s | 15.1 s | 162% |
| 12 | not measured | 23.1 s | 156% |

On 1 vCPU, 4 jobs at once took about twice the time of one job. With 8 jobs
the core was full and the last job ended after more than 3 minutes. On 2 vCPU
the CPU is full from 4 Claude jobs. More jobs then wait for the CPU.

## Memory

| What | Measured | Budget that the turn limit uses |
|---|---|---|
| The server at idle | less than 400 MB | about 1 GB |
| Each bot that works | 200 to 450 MB: the engine and its tool helpers | 700 MB |
| Each open browser | not measured | about 400 MB |
| Each bot desktop (Docker) | not measured | a cap of 4 GB and 2 CPUs for each desktop |

The budgets are larger than the measured values on purpose. They leave room
for long tasks and for the commands that bots run.
[Running on a container platform](self-hosting.md#running-on-a-container-platform-railway-render-kubernetes-cloud-run)
has the process counts and a table for containers.

## Limits

### Turn limit

On a Linux server the server holds a turn back when it would not fit, and
starts it when there is room. A waiting turn says so in its chat. The number
of turns at once is the smaller of:

- the memory, less a tenth (at least 320 MB), divided by 700 MB;
- the process limit, less a tenth (at least 32) and 40 for the server,
  divided by 60.

The turn limit also closes idle engines sooner: after 30 seconds for work
nobody watches, such as a routine or a teammate's task. A conversation that a
person used in the last 30 minutes keeps its engine for 10 minutes. A message
from the app, a chat channel, the API or `seira run` counts as a person. Seira 0.1.196 and older turn
the limit on only in a container; set `SEIRA_TURNS_MAX_RUNNING=auto` to turn
it on there.

### Fixed limits

| Limit | Value |
|---|---|
| Bots in one workspace | 100 |
| Conversations that one bot runs at once | 16 at most |
| Tasks in one burst | 200 |
| Burst tasks that run at once | 10 (change with `burst.maxParallel`, 1 to 100) |
| Bot desktops in per-bot or pool mode | 2 by default, at most 8 |

## Settings

| Setting | Default | What it changes |
|---|---|---|
| `SEIRA_TURNS_MAX_RUNNING` | Linux server: a number from the memory and the process limit. Windows and macOS: no limit. | The turns that run at once on the whole server. `auto` turns the limit on, a number sets it, `off` turns it off. |
| `SEIRA_SESSION_IDLE_MS` | 600000 (10 minutes); 150000 on a server with 1.5 GB of memory or less | How long an engine stays loaded after the last turn of its conversation. |
| `SEIRA_ACP_SHARED_RECYCLE_MS` | 60000 (1 minute) | When a shared engine process stops after its last session. |
| `SEIRA_BROWSER_MAX_RUNNING` | Up to 40% of the memory and of the process limit | The browsers that are open at once. |
| `threads.maxConcurrentPerBot` in `config.json` | 16 with the turn limit; else 1 for each 2 GB of memory (3 to 16) | The conversations that one bot runs at once. |
| `burst.maxParallel` in `config.json` | 10 | The burst tasks that run at once. |
| `memory.captureQuietMs` in `config.json` | 120000 (2 minutes) | When memory upkeep reads a quiet chat. **Bot Settings → Memory → Memory upkeep** turns it off for one bot. |

## Plan a server

1. Count the jobs that start in the same minute, not the bots you have.
2. Give each such job half to one vCPU.
3. Give the server 1 GB of memory, and 700 MB for each turn that must run at
   once. Add 400 MB for each browser.
4. Use the jobs-per-hour estimate for work that comes one job after another.
5. Run the [benchmark script](benchmarks.md#run-it-yourself) on the server
   when you need exact numbers.

## Known issues

- [#856](https://github.com/seira-bot/seira/issues/856): memory upkeep on
  OpenCode starts a new engine process and costs about as much CPU as the job
  it reads.
- [#857](https://github.com/seira-bot/seira/issues/857): the engine of a
  `seira run` or API job stays loaded for 10 minutes, also with the turn
  limit on. `SEIRA_SESSION_IDLE_MS` shortens it for every conversation.
