# Performance baseline

The performance baseline measures the real app with fixed scenarios, and gives each number with its variance.\
It has no limits that fail a run yet: it records where the app is, so that a later change can compare with it.

## Where it runs

1. The baseline MUST run only on a CI runner, or on another computer that it can use alone.\
   It MUST NOT run as a load on the computer of the owner, because it shows the app and keeps the processor busy.
2. On Windows, `.github/workflows/perf.yml` runs it on the `windows-2025` runner of GitHub, only when someone starts the workflow (`workflow_dispatch`).\
   No pull request and no push starts it, so it is not one of the checks of a merge.\
   GitHub starts `workflow_dispatch` only for a workflow that is on the default branch, so the workflow runs only after it is on `main`, and a run can then name another branch.
3. It uses a release build without a bundle (`tauri build --no-bundle`), its own folders and its own engine (`apps/desktop/e2e-app/profile.ts`), and a large folder that it makes in each run, with no download.
4. It drives only the WebView2 of the app, through the port of remote debugging of CI (Chrome DevTools Protocol): keys, IME edits and waits in the page.\
   It never presses a key of the system and never takes the foreground.
5. A passive sampler (`apps/desktop/e2e-app/perf/sampler.ps1`) reads the private bytes, the working set and the processor time of each process every second, in four groups: the app, its WebView2, the engine, and the processes of the terminal sessions.\
   It shows no window.\
   The processor time of a group in a span is the sum, for each process, of its time at its last sample in the span less its time at its first sample.\
   Thus a process that starts and ends between two samples, such as a short `git.exe` of the engine, is not in it, and the time of a process before its first sample in the span is not in it either.
6. macOS fills the same result later, and a run with a remote engine (O1) names the engine in the same result.

## Scenarios

Each scenario repeats.
A warm-up run, where there is one, is in `discarded` and not in the statistics.

| ID  | Scenario          | What it measures                                                                                                                                                                                                                                                                                                           |
| --- | ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S1  | Startup           | From the start of the process to each phase of the start (see below): the first start on the runner, 5 cold starts, each on a new profile, 9 warm starts with the engine running, and 5 starts with the engine stopped.                                                                                                    |
| S2  | Idle memory       | The memory of each group in 30 s of idle time after a start, 5 times.                                                                                                                                                                                                                                                      |
| S3  | Loaded memory     | The memory with the large folder and 5 terminals, after the terminals end, and of the engine after the app closes, 5 times.                                                                                                                                                                                                |
| S4  | Terminal output   | 50 MB of output into one terminal, plain or with colors and Korean wide characters: the throughput, and the processor time and memory of each group, 5 times each.                                                                                                                                                         |
| S4b | Keys under output | During the plain output, a letter or a Korean syllable through IME edits every 500 ms: the time until the echo of the program shows, the time of each part of its path (see below), and each lost, repeated or Latin result. Also with a blocking generator, and with letters that a client of the engine writes.          |
| S4c | Agent TUI         | A program that draws the whole alternate screen 30 times a second for 30 s, with cursor moves, colors and Korean text, and gets a letter or a Korean syllable every 500 ms: the lag of the frames, the echo of each key, and the processor time of each group, 5 times.                                                    |
| S5  | Large folder      | 100,000 files in git: the Explorer opens, expands a folder of 10,000 files and scrolls to its end, Quick Open finds a file, the search finds a text in 1% of the files, with the processor time of each group while it runs, and the Source Control view shows 1,500 changes and then 1,000 more, 5 times after a warm-up. |

The generators of the output (`flood.mjs` and `tui.mjs`) read the keys of the terminal in raw mode, as an agent's TUI does.\
They write the count and the time of each key, and the number and the time of each third frame, in the title of the terminal.\
The page records each title of the active tab with its time, so the baseline measures the echo after the output that came before it, as the user sees it.\
The page sees the title when the terminal has read the output up to it; the paint follows in the next frame.

Each total of the baseline takes its start and its end from one clock, so that it is never below 0.\
The clocks of two processes on Windows can differ by about 16 ms.\
A total that ends in the page starts in the clock of the page: the harness reads `performance.now()` of the page just before it sends the key, the click or the request, so the total also has that one read.\
The echo of S4b and S4c goes from the key to the title of the echo, the throughput of S4 from the first title of the output to its last, and each time of S5 from the action to the change in the page.\
`startup.usable` and each other phase of S1 that the harness sees take the clock of the harness, because the process starts before its page has a clock.\
A part that starts in one process and ends in another, such as a part of the echo path, `startup.document`, `startup.engineAnswer`, `startup.paint` and `frame.lag`, which compares the time of a frame in the generator with its arrival in the page, has `diagnostic` in the result.\
The summary leaves out the diagnostic series; they only help to find where a total spends its time.
The processor time of each group has its part in the kernel, `cpu.kernel`, such as the opens and the reads of files, which is diagnostic too.

The phases of S1, each from the start of the process:

1. `startup.webviewData`: the WebView2 data folder of the profile appears, only on a new profile.
2. `startup.engine`: a new engine writes the record of its pipe, which it does once it listens, only when no engine ran.
3. `startup.webview`: WebView2 answers on the port of remote debugging.
4. `startup.document`: the last document of the page starts.
5. `startup.engineAnswer`: the page gets its first answer of the engine, the end of its first `request` command of the IPC of Tauri.
6. `startup.paint`: the first contentful paint of the last document.
7. `startup.usable`: the Welcome tab lists a project of the engine.

The parts of the echo path of S4b, in the order that an echo takes them:

1. `input`: from the key in the page to the read of the generator, in four parts:
   1. `input.page`: from the key to the `request` command of the app core.
   2. `input.core`: from the app core to the engine, which takes the `session.write`.
   3. `input.engine`: from the engine to the end of its write into the pseudo-terminal.
   4. `input.read`: from that write to the read of the generator.
2. `console`: from the read to the moment when the console took the title of the echo.
3. `engine`: from that moment to the moment when the engine sends the echo to a probe client, one more client on its local pipe that attaches to the terminal (`apps/desktop/e2e-app/perf/probe.ts`).
4. `app`: from the engine to the stream of the page, which a probe in the page sees.
5. `terminal`: from the stream of the page to the title of the tab.

The probes send each output twice from the engine and scan each batch of the page, so the S4b runs are not runs of S4.

A lost, repeated or Latin key shifts each character after it, so the baseline matches the keys with the characters that the generator read by their text, with the fewest errors (`apps/desktop/e2e-app/perf/echo.ts`).\
A key has an echo and the times of its path only when the generator read its own character.\
A lost key and a key that the IME left as Latin letters have none, and a repeated or another character gives no key a time.\
Each error counts in `input.lost`, `input.repeated`, `input.latin` or `input.other`.

The app core and the engine note the parts of the input in the file that `VVORKFLOW_INPUT_TRACE` names, only in the runs of the baseline (`crates/vvorkflow-engine/src/input_trace.rs`).\
Each line has the part, the time and the count of the key bytes, never the bytes.\
The keys of a run start at the end of the file when the generator shows its first title, after the input of its command: a place in the file, and not a time, because the times of the file come from other clocks than the time of the first key.\
The file counts bytes and not keys, so its parts count only in a run where the generator read each key once, as it was sent.\
The answers of the terminal to the queries of a program, such as the place of the cursor, are escape sequences, and they also go to the engine as input, so the bytes in escape sequences do not count.\
The parts come from the clocks of the page, the harness, the app core, the engine and the generator, so a part can be a few milliseconds below 0, and each part is diagnostic.\
`blocked` is the time that the generator spent in its own writes before each read.\
Node can write to a console synchronously, and a program that blocks in its writes reads no key until a write returns.\
The generator of S4b waits for one turn of its event loop after each block of 64 KiB, as a TUI does, so S4b measures the terminal and not the generator.\
The variant `blocking generator` does not wait, and shows how a program that blocks in its writes holds its own keys.\
The variant `keys to the engine` writes each letter with `session.write` from the probe client of the engine, with no page and no app core on its path; `input.core` then starts at that client.\
The same blocking program holds its keys in any terminal, such as Windows Terminal.

The engine notes the parts of each search of S5 in the file that `VVORKFLOW_SEARCH_TRACE` names, only in the runs of the baseline (`crates/vvorkflow-engine/src/search_trace.rs`).\
The line has the count of the listed and of the read files, the readers, and the time of each part, never a path or a text.\
The parts are `search.list`, the list of the files before the first read, `search.open`, the open of each file with its checks for git data, `search.read`, the read and the check of its text, and `search.match`, the matcher.\
The readers run at the same time, and each part is the sum of their times, so a part can be longer than the search.\
The parts come from the clock of the engine and the total from the clock of the page, so each part is diagnostic.

## Result

1. `VVORKFLOW_PERF_OUT` gets `perf-windows.json`, in the form of `apps/desktop/e2e-app/perf/result.schema.json`, and `summary.md`, which the workflow puts in the summary of the run.
2. Each series has its samples and their median, minimum, maximum, 90th percentile, mean, standard deviation and coefficient of variation.
3. The result names the computer, the web view and its version, the commit, the build, and where the engine is.
4. The runners of GitHub differ between runs by 10 to 30%, and the processor of the runner is not always the same model: the result and the summary name it.\
   So the baseline is three runs of the workflow, and a comparison uses numbers of the same run, or of runs on the same processor.
