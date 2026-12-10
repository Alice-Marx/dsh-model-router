# DSH Model Router

English · [简体中文](README.zh.md)

[![npm version](https://flat.badgen.net/npm/v/@ljwei-stak/dsh-model-router)](https://www.npmjs.com/package/@ljwei-stak/dsh-model-router)

**Task-oriented model routing inside the standard DeepSeek Harness interface.**

Describe the result you want, choose suitable configured models or native CLI tools, review the plan, then follow execution and accounting from one workbench. This edition adds a **Model Router** sidebar entry and keeps the existing Harness workspace.

**Stable version: 0.86.0.** For Bot conversations, multi-Bot delegation, remote computers, private libraries, and routines, use the [full Bot edition](https://github.com/Alice-Marx/dsh-model-router/blob/main/README.md): **`@ljwei-stak/dsh-model-route-bot`**. Select one edition per profile.

## Install

1. In Harness **Plugins → Add plugin**, enter `@ljwei-stak/dsh-model-router@0.86.0`.
2. Enable it, quit Harness including its tray process, and restart.
3. Configure provider credentials/models in Harness **Models**, then open **Model Router** from the sidebar.

```powershell
dsh plugin --profile desktop add @ljwei-stak/dsh-model-router@0.86.0
```

<a id="dsh-go-mobile"></a>

## Use the plugin in DSH Go

1. In [DSH Go](https://github.com/ccch1mneyyy/dsh-Go), set up and select the Android **on-device engine**. Open **Settings → Plugins → Installed → Import from local**, choose the `dsh-model-router` npm `.tgz` with DSH Go support, enable it, and restart the engine if prompted. From the app's terminal, you can also run `dsh plugin --profile web add @ljwei-stak/dsh-model-router@0.86.1-dsh-go.2`. Install one edition per profile.
2. Add a model route in the current host's Harness model settings. In native chat, tap **Plan route** above the composer, add a task, and send. You can also type `/router Compare two approaches to organizing these docs`. The command produces a recommendation.
3. For a native card, ask the model to call `model_router_routes` to list configured routes or `model_router_plan` to make a plan. For the full routing workbench, look for **Model Router** under **All features → Plugins**, or open it from the sidebar in **DSH Web**.

For **SSH** or **DSH Remote**, install the package in the DSH profile on the machine that runs it. Commands and tool cards are available in native chat. The **Plan route** button requires the on-device DSH Go bridge. To use the full Bot workspace, install `@ljwei-stak/dsh-model-route-bot@0.86.1-dsh-go.2` on an SSH host, open that host's DSH Web, and use routing from a Bot conversation. The DSH Remote relay provides native chat only. CLI and desktop capabilities depend on the host platform and runtime. See the [DSH Go installation guide](https://github.com/ccch1mneyyy/dsh-Go/blob/main/docs/guide/en/08-plugins.md).

## Run your first task

1. In **Model configuration**, refresh exact routes and enter known prices/capabilities. Unknown information can remain blank.
2. In **Task & execution**, start with **Project check**, **Organize documentation**, or **Compare approaches**, then edit the task and acceptance criteria. **Undo template** restores the previous text.
3. Choose **Next: preview execution → Preview execution plan**. Inspect models/tools, workspace, permissions, and API cost or subscription usage estimates.
4. Confirm the required items to start execution. Review output, receipts, cancellation, and supported retries in **Execution history**.

The current application uses Chinese interface labels; these English descriptions explain the corresponding controls.

![Actual workbench component with offline demonstration data](https://raw.githubusercontent.com/Alice-Marx/dsh-model-router/main/.github/assets/workbench-task.png)

*Models, prices, usage, and paths in the screenshot are examples; it does not show a live model run.*

## Workbench features

| Page | What it provides |
| --- | --- |
| Task & execution / 任务与执行 | Single-route, dependency-based team, and exact-model planning; optional route comparison and manual package assignment; preview and confirmed execution. |
| Model configuration / 模型配置 | Exact route profiles, prices, quality evidence, billing preferences, and CLI model mappings. |
| Native tools / 官方工具 | Detection, supported install methods, login/readiness inspection, and interactive CLI terminals. |
| Budget & safety / 预算与安全 | Per-task estimates, API daily/monthly limits and reservations, separate subscription calls/tokens, review policy, and explicit feedback. |
| Execution history / 执行记录 | Results, receipts, attempt status, cancellation, supported retries, and reconciliation of interrupted/unknown effects. |

Tool jobs distinguish queueing, dependency installation and post-install verification, and show elapsed time and the last output time. If execution verification times out after installation, the installed version remains visible and can be checked again. Windows interactive terminals use ConPTY with Job process-tree tracking; cold bootstrap and process creation have separate deadlines. dsh-TUI installation and managed execution use the same official dsh 0.2.2-rc.3 runtime.

**ZCode TUI** uses the vendor-supplied beta package `@mbearo/zcode`. Choose npm or pnpm in Native tools; the shell command remains `zcode`, and `zcode login` opens account login. Keep optional dependencies for the matching native platform package. Node.js 22.16.0 or newer is required. Managed execution supports read-only tasks and workspace edits through the Host sandbox; an explicit CLI model is passed with `--model`.

Route comparison and execution preview run locally without model calls. Confirmation starts the selected provider or supported tool. **Model routing is read-only**; editing requires **Team → Native-tool collaboration → Edit files**. Tool installation/login and readiness for a specific managed execution mode are separate checks. Vendor-native processes run as the current system user; a worktree organizes changes rather than restricting system access.

Draft task, mode, exact model, and explicit estimate survive page remounts in the **current window's memory**. Closing the app or reloading the client clears the draft. Close **Needs your attention** with **×** and restore it from the header; the device remembers this visibility preference. Failed-run reminders open the relevant record.

API money and reservations are separate from subscription calls/reported tokens. Missing usage remains unknown; provider bills remain authoritative. Switching a subscription attempt to API requires fresh admission and the relevant confirmation. Review remote effects before retrying an interrupted task.

## Switch editions

Remove the current package entry in plugin management, then add the full Bot package in the same Harness profile. Retain your data directories and configured Bot home. Both editions share the routing configuration; enable one at a time.

## License and support

[MIT license](https://github.com/Alice-Marx/dsh-model-router/blob/main/LICENSE) · [Full guide](https://github.com/Alice-Marx/dsh-model-router/blob/main/README.md) · [Issues](https://github.com/Alice-Marx/dsh-model-router/issues) · [Installation files](https://github.com/Alice-Marx/dsh-model-router/releases/latest)
