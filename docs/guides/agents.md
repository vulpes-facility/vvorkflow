# Agents

An agent, such as Claude Code, Codex or Antigravity, runs as its own program in a terminal tab.\
Install each agent on the computer that runs the engine.\
To let agents exchange messages, see [Pager](pager.md).

## Start an agent

In an open workspace, run `claude`, `codex` or `agy` in a terminal.\
You can also open **Settings > Agents** and select **Start** next to the agent to run the command in a new terminal.

**Settings > Agents** also shows where the engine finds each agent.\
To change the command of **Start**, use these fields.

1. Enter the executable path or command name in **Path** without surrounding quotes.\
   Leave it empty to use the detected executable.
2. Enter **Arguments** on one line as you would in the engine’s default shell, for example `--profile "code review"`.
3. Select **Save** to keep the values for that engine or **Reset** to use the detected program again.

The app quotes the executable path and passes the argument line to the shell as written.\
The shell interprets quotes, variables and operators in that line.\
The app adds no flags to the command.

## See the instruction files

Open **Agents** in the activity bar to see the allowance of Claude Code, Codex and Antigravity and the instruction files that they read.\
The view has the sections **Allowance**, **Workspace** and **User**.\
Each section folds as a whole and is open each time you open the view.

Under **Workspace**, choose a worktree to open files such as `CLAUDE.md`, `AGENTS.md` or `.codex/config.toml` in the editor.\
On the local engine, select a file under **User** to open it in a read-only editor tab.

## Check the allowance

For a detected program, **Allowance** shows a meter with the allowance left for each period.\
Each meter shows its local reset time when available.\
Select the row of an agent to see the status, source, engine, update time and any token or cost figures.

The report expires at the first reset or after 15 minutes, whichever comes first.\
Return to **Agents** to refresh expired reports, or select **Refresh** in the header of **Agents** to update the visible reports now.\
If a read fails, **Stale as of** identifies the last available figures.

All windows on the same engine share the last report for each agent.\
The engine saves one private copy of the report.\
When you start the server without `--app-settings`, it keeps the report in the local data folder of your OS account, separately for each projects root.\
This also applies to a [local forward](remote-engines.md#connect-through-a-local-forward).\
After you restart the app or the computer, **Agents** shows the saved figures while the engine checks for updates.\
The time on a saved report is the time of the original reading.\
The engine keeps no history.\
If you change accounts in an agent program, select **Refresh** or wait for the next Claude Code report.

Codex and Antigravity read usage automatically from the account on the connected engine.\
A custom start command disables the Codex and Antigravity checks.\
Claude Code reports its usage through its status line.

### Show the usage of Claude Code

On the local engine, open **Settings > Plugins** to check the sources and the last [Claude Code status line](https://code.claude.com/docs/en/statusline) report.\
The app changes the Claude Code status line only with your consent in **Plugins**.

If you have no status line, select **Enable status line**, review the file and command, and select **Enable**.\
The line shows the model, context usage and available limits inside and outside vvorkflow.\
Only a vvorkflow workspace terminal sends numeric usage fields to the local engine.\
To restore the previous state, select **Remove status line** and confirm.\
The app removes only the unchanged entry it added.

If you already have a status line, the app leaves it in place.

1. Select **Copy prompt** in **Plugins**, paste the prompt into Claude Code, and send it.\
   The prompt asks `/statusline` to keep your status line and to pipe its input through the command with `--passthrough` first.
2. Start Claude Code in a workspace terminal and check **Last report** in **Plugins**.

On supported plans, Claude Code includes limits only after its first API response.\
A report with only tokens or cost cannot replace a report with limits.\
To check limits directly, run [`/usage`](https://code.claude.com/docs/en/costs#using-the-usage-command) in Claude Code.

## Let an agent start another agent

An agent can start another agent in a new terminal of its workspace.\
The caller MUST be a [registered agent](pager.md#start-a-registered-run) in its own workspace terminal.\
Agent launches are off by default.\
Turn on **Settings > Agents > Agent launches** and select the agents, models and efforts that you allow.\
The agent uses `vv ide agents` to check this selection.

```sh
vv ide launch codex --prompt "Review the changes in this workspace."
vv ide launch claude --prompt - < instructions.txt
vv ide launch agy --prompt "List the failing tests."
vv ide terminals
```

The first prompt starts an interactive session.\
Use 1 to 4096 UTF-8 bytes.\
The only allowed control characters are a tab and a line feed.\
You can read the first prompt in the launch record in [Pager](pager.md#read-pager-activity).\
The terminal list shows its size in bytes.\
Send later instructions by [direct message or in a room](pager-messages.md).

A Windows batch file, such as the `.cmd` file that npm installs, cannot receive a line feed.\
It also cannot receive a prompt that makes its command line longer than the 8191 characters of `cmd.exe`.\
Each `%` counts as eight characters there.\
For these prompts, select a native executable, such as an `.exe` file, in **Settings > Agents**.

Use `--worktree <path>` to choose an open worktree and `--profile <name>` to choose a shell profile.\
`vv ide launch shell` takes no prompt.\
See [IDE actions of agents](../architecture/workbench.md#ide-actions-of-agents) for the exact rules.
