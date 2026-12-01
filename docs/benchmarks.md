# Benchmarks

Seira runs the engines you already use: Claude Code, Codex, OpenCode and others.
The engine and its model decide how smart and how fast an answer is. These
benchmarks measure what Seira itself adds: the install, the memory and CPU it
keeps, the time it takes to start, and the time it adds to each chat turn.

Every number in [Results: a small VPS](#results-a-small-vps) comes from one script,
[`scripts/bench-server.ts`](../scripts/bench-server.ts), run on a released
version. The raw output is in [`docs/benchmarks/`](benchmarks/). Run the script
on your own server to get your own numbers (see [Run it yourself](#run-it-yourself)).

## Results: a small VPS

Seira 0.1.194 from npm, on a VPS with 2 vCPU (Intel Xeon Silver 4216, 2.10 GHz),
7.3 GB of memory, Ubuntu 26.04.1 LTS and Node 24.22.3. Two runs on 2026-11-26,
one after the other, with nothing else running on the server.

| Measure | Run 1 | Run 2 |
|---|---|---|
| Install with npm, empty cache | 10.7 s | 6.2 s |
| Download / on disk | 55 MB / 166 MB | 55 MB / 166 MB |
| Start to healthy, new data folder (median of 5) | 2.9 s | 2.9 s |
| Start to healthy, existing data folder (median of 5) | 2.7 s | 2.8 s |
| Memory at idle, both processes | 390 MB | 383 MB |
| CPU at idle (one core = 100%) | 0.6% | 0.7% |
| CPU in the first minute after start | 12.9% | 12.0% |
| Seira time per chat turn, p50 / p95 | 397 ms / 430 ms | 392 ms / 422 ms |
| Part of that before the model request, p50 | 371 ms | 363 ms |
| 10 bots get a message at once: last turn ends after | 3.9 s | 4.0 s |
| `/api/health` at max load | 2,586 req/s, p99 37 ms | 2,927 req/s, p99 32 ms |
| `/api/health` at 100 req/s, p50 / p99 | 1.5 ms / 3.7 ms | 1.7 ms / 3.5 ms |
| List of 12 bots at max load | 638 req/s, p99 139 ms | 731 req/s, p99 133 ms |
| List of 12 bots at 100 req/s, p50 / p99 | 3.3 ms / 12.0 ms | 3.3 ms / 12.1 ms |

Install time depends on the network to the npm registry. The other numbers
depend on the CPU.

### What the numbers show

- **Small enough for a 2 vCPU server.** At idle Seira uses about 0.7% of one
  core and less than 400 MB of memory. After 81 chat turns on 11 bots the
  memory was 534 MB (run 1) and 550 MB (run 2).
- **Two processes.** `seira serve` keeps a small supervisor (about 122 MB) that
  starts the server again if it stops. The server itself uses about 260 MB.
- **The first 20 seconds are busy.** After a start, Seira runs the sandbox
  self-check (33 checks in less than 1 second) and prepares the browser. On the
  first start in a data folder it also installs OpenCode as a free engine. The
  CPU is back at idle after about 20 seconds.
- **The model decides the speed of a chat.** A real model takes seconds for an
  answer. Seira adds about 0.4 s to each turn on this CPU, most of it before the
  request goes to the model.
- **Turns that start together wait for each other.** 10 bots that get a message
  at the same moment finish in about 4 s, which is 10 times the time of one
  turn. So the work before the model request does not run in parallel. With a
  real model the bots still wait for the model in parallel.
- **The HTTP API is fast at normal load.** At 100 requests per second the p99
  is under 4 ms for health and about 12 ms for the bot list.

### Notes for Ubuntu 26.04

- Ubuntu 26.04 has Node 22 in its own packages, without npm. Seira needs Node 24.
  Install it from NodeSource, as the [VPS guide](deploy-vps.md) shows.
- The one-command Docker installer accepts Ubuntu 22.04 and 24.04. On 26.04 it
  stops, unless you set `SEIRA_INSTALL_ALLOW_UNTESTED_OS=1`.
- A minimal Ubuntu 26.04 has no `unzip`. Without it Seira cannot prepare Chrome
  at the first start, and bots use the engine's own browser. Run
  `npx @seira-bot/seira browser install --with-deps` to give bots a browser.

## Results: real models on a small VPS

Seira 0.1.194 in Docker (`ghcr.io/seira-bot/seira`), on a second VPS with 2 vCPU
(AMD EPYC 9754), 7.6 GB of memory and Ubuntu 24.04. On 2026-11-26, 164 tasks
went to real models: Claude Opus 5.5, Sonnet 5.5 and Haiku 5.5 (effort medium),
Codex GPT-6.2 Sol, GPT-6.1 Terra and GPT-6 Luna (effort medium), and the free
OpenCode model. 156 tasks passed the answer check.

A separate harness ran these tests, not `bench-server.ts`. Issue
[#662](https://github.com/seira-bot/seira/issues/662) has the method, all
tables and each failure. The summary data is in
[`2026-11-26-vps-2vcpu-real-models.json`](benchmarks/2026-11-26-vps-2vcpu-real-models.json).

Memory in this section is PSS. A memory page that processes share counts once,
split between them. So PSS is lower than the RSS sum in the table above.

### One model at a time

The task: make a file with a table of the first 10 prime numbers, read it back,
and reply with the sum. Each run starts a new chat. 3 runs per model.

| Model | Engine memory, p50 | Task time, p50 / p95 | Follow-up in the same chat, p50 | Input tokens of an empty turn | Input / output tokens of the task |
|---|---|---|---|---|---|
| Claude Opus 5.5 | 235 MiB | 7.1 s / 7.3 s | 1.0 s | 23,505 | 48,319 / 319 |
| Claude Sonnet 5.5 | 377 MiB | 5.4 s / 5.9 s | 1.0 s | 23,397 | 47,831 / 242 |
| Claude Haiku 5.5 | 226 MiB | 5.6 s / 6.0 s | 0.8 s | 24,227 | 50,210 / 514 |
| GPT-6.2 Sol | 442 MiB | 23.4 s / 26.4 s | 4.9 s | 20,425 | 84,032 / 425 |
| GPT-6.1 Terra | 327 MiB | 9.9 s / 13.9 s | 4.3 s | 20,157 | 41,092 / 207 |
| GPT-6 Luna | 336 MiB | 10.3 s / 10.3 s | 4.1 s | 19,531 | 40,105 / 186 |
| OpenCode `beam-free` | 452 MiB | 16.3 s / 19.0 s | 3.6 s | 12,003 | 42,670 / 168 |

Engine memory is the peak of the new engine and its MCP helper processes. A
follow-up uses the engine that is still loaded, so it adds no memory. With 3
runs, p95 is the slowest run.

### Many tasks at once

The same task on a pool of bots of one engine, all sent at the same moment.

| Engine (model) | Tasks at once | Passed | Memory peak | Task time, p50 / p95 | CPU, mean (2 vCPU = 200%) |
|---|---|---|---|---|---|
| Claude (Haiku 5.5) | 1 | 1/1 | 657 MiB | 4.9 s / 4.9 s | 52% |
| | 4 | 4/4 | 1,909 MiB | 8.6 s / 9.3 s | 161% |
| | 8 | 8/8 | 3,531 MiB | 15.1 s / 17.8 s | 162% |
| | 12 | 12/12 | 3,645 MiB | 23.1 s / 28.5 s | 156% |
| Codex (GPT-6 Luna) | 1 | 1/1 | 678 MiB | 11.2 s / 11.2 s | 15% |
| | 4 | 3/4 | 1,135 MiB | 11.5 s / 13.7 s | 61% |
| | 8 | 7/8 | 1,752 MiB | 15.3 s / 23.1 s | 84% |
| | 12 | 11/12 | 1,772 MiB | 15.6 s / 26.4 s | 111% |
| OpenCode (`beam-free`) | 1 | 1/1 | 908 MiB | 29.5 s / 29.5 s | 22% |
| | 4 | 4/4 | 1,637 MiB | 18.2 s / 21.9 s | 73% |
| | 8 | 8/8 | 2,341 MiB | 20.9 s / 22.1 s | 128% |
| | 12 | 12/12 | 2,988 MiB | 50.8 s / 149.5 s | 70% |

The memory peak includes the server and engines that were still loaded from
earlier rows. The failed Codex tasks gave a wrong sum. They were not server
failures.

### What the real-model numbers show

- **Each bot that works adds about 200 to 450 MiB.** That is the engine and
  its MCP helper processes. When many bots work at once, each new engine adds
  about 190 to 250 MiB, because the processes share more pages. OpenCode starts
  one shared server (about 500 MiB with the first bot), then adds about
  100 MiB for each bot.
- **The MCP helpers are a large part.** Each engine starts its own 4 or 5 Node
  helper processes. They are 41% of the engine memory on Claude and 48% on
  Codex.
- **CPU is the limit on 2 vCPU, not memory.** From 4 Claude tasks at once the
  CPU stays near 160%, and the task time grows from 4.9 s to 23.1 s at 12
  tasks. Codex and OpenCode do more of the work at the provider.
- **Memory stays well below 8 GB.** 12 Claude tasks at once peaked at 3.6 GiB,
  and the server kept at least 2.4 GiB free. No turn waited for memory.
- **Each turn has a fixed token cost.** An empty turn sends about 23,000 to
  24,000 input tokens on Claude, about 20,000 on Codex and 12,000 on OpenCode.
  The prompt cache serves most of them.
- **Departments multiply tokens.** A chief that gives work to 2 teammates used
  130,000 to 400,000 input tokens per job, 5 to 10 times one bot alone.
- **Memory comes back.** After the load, when all engines had stopped, the
  server used 374 MiB with 53 bots. Before the load it used 426 MiB.

## Results: CPU per job on 1 vCPU

Seira 0.1.196 from npm, on the VPS of [Results: a small VPS](#results-a-small-vps)
(Intel Xeon Silver 4216, 2.10 GHz, 7.3 GB of memory, Ubuntu 26.04.1 LTS,
Node 24.22.3), on 2026-11-30. systemd kept the server and every process it
started on one core (`AllowedCPUs=0`), so the server had 1 vCPU. The test
client ran on the other core. Every job used the free OpenCode model
`opencode/beam-free` (OpenCode 2.2.5), so no AI account was necessary.

The task is the same as in [One model at a time](#one-model-at-a-time). A job
passed when the reply had the correct sum. Each job started with `seira run`
in a new conversation. The CPU time is the CPU of the server's cgroup: the
server, the engines, their tool helpers and memory upkeep. The memory is the
cgroup's `memory.current`, which includes the file cache.

[`2026-11-30-vps-1vcpu-opencode.json`](benchmarks/2026-11-30-vps-1vcpu-opencode.json)
has the raw data and each job's reply.

### Jobs at once on 1 vCPU

| Jobs at once | Passed | Last job ends after | CPU time per job | CPU, mean (1 vCPU = 100%) | Memory peak |
|---|---|---|---|---|---|
| 1, new bot each time (3 runs) | 3/3 | 19.5 s to 25.1 s | 13.1 s to 14.1 s | 57% to 68% | 636 to 754 MB |
| 1, same bot again (3 runs) | 3/3 | 18.4 s to 69.3 s | 13.9 s to 65.1 s | 66% to 94% | 757 to 1,337 MB |
| 2 | 2/2 | 37.6 s | 15.5 s | 83% | 1,203 MB |
| 4 | 4/4 | 42.0 s | 8.3 s | 79% | 882 MB |
| 8 | 8/8 | 200.7 s | 22.3 s | 89% | 1,939 MB |

The third "same bot again" run took 69.3 s and 65.1 s of CPU time. Memory
upkeep of the earlier jobs probably ran at the same time: the memory went up
to 1,337 MB. Engines from earlier rows were still loaded in some rows. The free model is
faster or slower from one minute to the next, so the job time changes more
than the CPU time.

### The whole cost of one job

Each run started a new server with a new data folder, waited until it was
idle, ran one job, and then measured the server for 15 more minutes. The first
job of a server also starts the shared OpenCode process, so it costs more than
the jobs in the table above.

Both runs closed the engine 10 minutes after the job. `seira run` sends its
task as a person, and the turn limit keeps the engine of a conversation that a
person used in the last 30 minutes. So the turn limit did not change the cost
after a `seira run` job. The job itself cost more CPU in the second run. That
is one sample, and the free model changes speed from minute to minute.

| Measure | Turn limit off (0.1.196 default) | Turn limit on (`SEIRA_TURNS_MAX_RUNNING=auto`) |
|---|---|---|
| Job passed | yes | yes |
| Job time | 32.9 s | 71.8 s |
| CPU time during the job | 24.8 s | 45.8 s |
| CPU, mean / peak | 75% / 104% | 64% / 101% |
| Engine stays loaded after the job | 10 minutes | 10 minutes |
| Memory while the engine stays loaded | about 280 MB more | about 240 MB more |
| CPU time in the 15 minutes after the job | 83.1 s | 80.2 s |
| The same, idle server with no job | 30.4 s | 30.4 s (from the first run) |
| Extra CPU time after the job | about 53 s | about 50 s |

The same job on 2 vCPU, with the turn limit off, took 21.5 s and 27.1 s of
CPU time, with a peak of 194%. So one job can use more than one core for a
short time.

### What the 1 vCPU numbers show

- **One job uses about two thirds of one core while it runs.** A job on a
  loaded OpenCode process costs about 13 to 17 s of CPU time, and 65 s once
  when memory upkeep probably ran at the same time. The first job,
  which starts the OpenCode process, costs about 25 to 46 s.
- **Up to 4 small jobs at once stay usable on 1 vCPU.** 4 jobs at once took
  about twice the time of one job. 8 jobs at once filled the core, and the
  last job ended after more than 3 minutes. Every job passed.
- **Memory is not the first limit.** 8 jobs at once used 1.9 GB at the peak.
- **A job costs CPU after its reply.** Two minutes after the chat goes quiet,
  memory upkeep starts one more OpenCode process and uses up to one core for
  about 20 to 30 seconds. In the 15 minutes after a job the server used about
  50 s more CPU time than an idle server. That is one to four times the CPU
  time of the job itself.
- **Idle engines cost CPU too.** While the engine stayed loaded, its 3
  OpenCode processes used about 4 to 5% of the core. After they closed, the
  server used about 2.5%.
- **A failed job still costs CPU.** Two jobs that the free model refused
  (its free usage limit was reached) cost 12 and 17 s of CPU time.
- [Capacity and limits](capacity.md) turns these numbers into a sizing guide.

## Run it yourself

You need a Linux server with Node 24 or newer. For the HTTP part, put
[oha](https://github.com/hatoo/oha) on `PATH`. Without oha the script skips that
part.

```sh
curl -fsSLO https://raw.githubusercontent.com/seira-bot/seira/main/scripts/bench-server.ts
node bench-server.ts --out bench-server.json
```

- The script installs the newest release into a temporary folder. `--version 0.1.194` picks a version.
  `--seira PATH` measures a `seira` command that you installed already.
- Each server gets a temporary data folder and port 28799. Your own Seira data and port 8799 stay untouched.
- It uses no AI account and sends nothing to a model provider. A fake model on 127.0.0.1 answers each turn.
- It takes about 8 minutes. It writes `bench-server.json` and a summary table in `bench-server.md`.
- Stop other heavy work on the server first. A busy server gives slower numbers.

## What each number means

| Measure | How the script gets it |
|---|---|
| Install | `npm install` of `@seira-bot/seira` into an empty folder with an empty npm cache. Download is the size of that cache. On disk is the size of `node_modules`. |
| Start to healthy | From the start of `seira serve` to the first `200` from `/api/health`. Five runs with a new data folder, five with a data folder that a previous start filled. The table shows the median. |
| Memory at idle | The sum of the resident memory (RSS) of every process of the server, after 2 to 3 minutes without work. |
| CPU at idle | CPU time of every process of the server, sampled every 10 seconds. The table shows the mean of the last 60 seconds of a 180-second idle period. |
| Seira time per chat turn | A fake OpenAI-compatible model on 127.0.0.1 answers "OK" at once. The script sends a message and waits for the turn to end on the event stream. The model takes about 0 ms, so the time is the work of Seira. One bot, 50 turns after one warm-up turn. |
| Bots at once | 10 bots each get one message at the same time. Three rounds. The table shows the time until the last turn ends. |
| HTTP | oha for 20 seconds per run. Max load: 50 connections, as fast as the server answers. Fixed rate: 10 connections at 100 requests per second with `--latency-correction`, which counts the time a request waits to be sent. |

## Agent benchmarks

The numbers above describe Seira, not the engine. To compare how well an engine
does real work, use a standard agent benchmark. These are the common ones in
2026:

| Benchmark | What it measures | Fit for Seira |
|---|---|---|
| [Terminal-Bench 2.1](https://github.com/harbor-framework/terminal-bench-2-1) | Tasks in a terminal inside a container: coding, system work, data work. Runs on the [Harbor](https://docs.harborframework.com) framework, which already has Claude Code, Codex and OpenCode agents. | Best fit. Run the same engine directly and through Seira. Equal scores show that Seira keeps the engine's quality. |
| [SWE-bench Verified](https://www.swebench.com) | 500 real GitHub issues: the agent writes a patch, and the project's tests check it. | Good for coding claims. The official board takes new entries only with a paper. |
| [τ²-bench](https://github.com/sierra-research/tau2-bench) | A support agent talks to a simulated customer and uses tools under rules (airline, retail, telecom). | Fits bots that serve customers. |
| [GAIA](https://huggingface.co/spaces/gaia-benchmark/leaderboard) | General assistant questions that need search, files and several steps. | Fits a research bot. |
| [OSWorld-Verified](https://os-world.github.io) | 369 tasks on a real desktop with mouse and keyboard. | Fits computer use only. |
| [MCP-Universe](https://mcp-universe.github.io) | Tasks that need tools from MCP servers in six areas. | Fits connected apps and custom MCP servers. |

Each run of these needs a model account and costs money. The Terminal-Bench
board asks for 5 trials of every task. Publish such a score with the engine,
model, Seira version, trial count and date, as the boards do.

### How other projects publish footprint numbers

Small agent projects often publish a table of memory, start time and install
size. Many copy the numbers of other projects from their README files. Measure
every project on the same server with the same script before you compare. A
single-process agent and Seira do different work: Seira also serves the web
app, the event stream, the bots' sandbox and many bots at once.
