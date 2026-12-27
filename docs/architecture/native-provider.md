---
type: Architecture
title: Native Roadmap Provider
description: How to build and test the self-contained, offline macOS provider that runs the fourteen roadmap operations.
status: draft
tags: [architecture, spi, provider, quickjs, macos]
generated:
  by: northstar/0.5.7
  at: "2026-12-25T12:00:00Z"
stale_after: "2027-06-23T12:00:00Z"
---

# Native Roadmap Provider

`native/` builds one macOS binary that offers all fourteen operations of `@helms-ai/northstar-roadmap@1`, version 1.4.0. A host such as Workshop sends its saved roadmap in each request and stores what comes back. The binary opens no file, has no network and keeps nothing between requests. It is not part of the installed plugin.

## Build the provider

You need macOS, Node 24 and Apple Swift 6.4.2. The build stops if the Swift version differs, because a different compiler can produce different bytes.

```sh
node native/build.mts --identity identity.json --out <new directory>
```

The host's plugin owner supplies the identity file. Lifecycle replies repeat these values exactly. Every other reply names the provider by the `id` of the offer for this contract and version. If no offer matches, the provider exits without a reply.

```json
{
  "pluginID": "example.roadmap",
  "version": "1.0.0",
  "offers": [
    {
      "id": "example-provider",
      "contract": "@helms-ai/northstar-roadmap@1",
      "contractVersion": "1.4.0",
      "operations": [
        "import_roadmap", "initialize_roadmap", "load_workspace", "upsert_step", "delete_step",
        "edit_trajectory", "steer_idea", "verify_ship", "harvest_reality", "generate_swarm_brief",
        "validate_and_sync", "portfolio_rollup", "render_panel", "plan_github_sync"
      ]
    }
  ]
}
```

The same source, identity file and toolchain give the same bytes from any folder. The toolchain includes the macOS SDK, which the build does not check. The tested pair is Swift 6.4.2 with macOS SDK 27.2 (26B118). The output is a universal, ad hoc signed binary for macOS 14 or later.

## Build it inside another Swift package

Use this when the host must compile and sign the provider from its own source. Node runs only for the export, not during the Swift build.

```sh
node native/build.mts --identity identity.json --sources <new directory>
```

The command writes two targets. Copy both into the package's `Sources` folder.

| Target | Contents |
| :--- | :--- |
| `NorthstarEngine` | QuickJS with its licence, the C bridge, and `embedded.h` with the engine as readable text |
| `Provider` | `main.swift`, which reads the request and writes the reply |

The package needs only normal settings:

```swift
// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "RoadmapProvider",
    platforms: [.macOS(.v14)],
    targets: [
        .target(
            name: "NorthstarEngine",
            exclude: ["LICENSE"],
            cSettings: [.define("NDEBUG"), .define("QUICKJS_NG_BUILD")]
        ),
        .executableTarget(name: "Provider", dependencies: ["NorthstarEngine"]),
    ],
    cLanguageStandard: .c11
)
```

- **Export again** when the identity file or the engine changes. `embedded.h` holds both.
- **Do not edit the exported files.** Change them here and export again.
- **Strip the binary before you sign it,** with `strip -S -x`. Otherwise it holds the full paths of the build folder.
- **Expect compiler warnings from `quickjs-amalgam.c`.** The file is unchanged from its release, so do not treat its warnings as errors.
- **Keep the main thread's stack at 8 MB,** the macOS default. The bridge lets the engine use 4 MB of it.
- **Include the notices** for QuickJS, the Unicode data, the atomics header by Marcin Kolny, and Northstar.

A package build gives the same replies as `--out`, but not the same bytes.

## Requests and replies

The process reads one JSON object, writes one reply and exits. Input and output can each hold at most 1,048,576 bytes. The limit covers the whole JSON message, after escaping.

| Input | Reply |
| :--- | :--- |
| Direct SPI 0.2 request | The result or an error |
| `workshop-worker@1` envelope around a request | The same envelope, with the result or error in `text` |
| `workshop-lifecycle-probe@1` handshake or health | The challenge plus the build identity |
| A wrong envelope, a wrong probe or an unknown `schema` | Exit code 64 and no output |

### Operations

| Operation | Result |
| :--- | :--- |
| `import_roadmap` | A new roadmap from the text of [Northstar files](#import-northstar-files), with objective scores |
| `initialize_roadmap` | A [new roadmap](#start-a-new-roadmap) with a vision, non-goals and objectives, but no steps |
| `load_workspace` | The saved roadmap in its saved order, with new objective scores |
| `upsert_step`, `steer_idea`, `verify_ship` | A change set |
| `delete_step` | The ID of the [step to delete](#delete-a-step) |
| `edit_trajectory` | The [new vision, non-goals and objectives](#edit-the-vision-non-goals-and-objectives), with objective scores |
| `harvest_reality` | Commits, pinned issues, steps to verify and differences from GitHub, all from the supplied facts |
| `generate_swarm_brief` | One engine prompt for each of the three agents |
| `validate_and_sync` | The engine's checks and critical path. It never syncs, so `syncedSurfaces` is always empty |
| `portfolio_rollup` | Step counts for each requested project |
| `render_panel` | One screen of the roadmap, as a [panel to draw](#draw-a-panel) |
| `plan_github_sync` | The changes that would make the roadmap and GitHub agree, as a [plan to review](#plan-a-github-sync) |

A change set holds `baseRevision`, the added steps, and the changed steps. A changed step has its ID and only the fields that changed. An empty string clears a link. The host applies a change set only while `baseRevision` is still its saved revision. The same rule covers `delete_step` and `edit_trajectory`.

### Who can edit

The host sets `actor`. A request without it counts as an agent's.

- Only a person can edit a pinned, blocked or parked step, or pin a step.
- Only a person can delete a step, or edit the vision, non-goals and objectives.
- Only a person can set a step to shipped with `upsert_step`. Agents use `verify_ship`.
- `verify_ship` ships a step only when every exit criterion is verified. Otherwise it records the criteria and keeps the status.
- If the step has a linked issue, an agent also needs a supplied fact that shows the issue as closed. A person can ship while the issue's state is unknown, but not while it is open.

### Errors

| Code | Meaning |
| :--- | :--- |
| `INVALID_PARAMS` | Damaged JSON, a wrong protocol or contract, or a missing, extra or wrong field |
| `UNSUPPORTED_OP` | The contract has no such operation |
| `NOT_FOUND` | The roadmap has no such step, idea or objective, or the change needs a saved roadmap |
| `DENIED` | An agent tried an edit, or answered a sync decision, that needs a person |
| `STEP_IN_USE` | Another step depends on the step to delete |
| `OBJECTIVE_IN_USE` | A step names an objective that the new list leaves out |
| `DAG_CYCLE` | The edit would create a dependency cycle |
| `ROADMAP_TOO_LARGE` | The request or reply is over the size limit, a dependency chain is too long, a list has more than 10,000 objectives, or `validate_and_sync` got more than 2,000 open steps |

An edit is refused only for a problem that it adds. Older faults in the roadmap never block other work.

### Differences between the contract and the engine

- The engine has four impact levels, but the contract scores impact from 1 to 5. Level 3 counts as Medium in the engine's analysis. Replies keep the saved number.
- The engine needs a commit, pull request or release as evidence before it ships a step. The contract has no field for one, so `verify_ship` does not ask for it.
- The critical path covers remaining work, so it leaves out shipped steps.

## Start a new roadmap

`initialize_roadmap` starts a roadmap for a project that has no Northstar files. Every field is required, and any other field is an error.

| Request field | Value |
| :--- | :--- |
| `repoPath` | The project's path |
| `repoSlug` | `owner/name` without spaces, or `local/folder` if the project has no remote |
| `revision` | The number that the host gives the new roadmap, from 0 |
| `vision` | Text, which can be empty |
| `nonGoals` | A list of texts. The list can be empty, but its items cannot. |
| `objectives` | A list of titles, with the same rule. They become `NS-1`, `NS-2` and so on. |

The result has the same format as a `load_workspace` result, with no steps or ideas. Later, `edit_trajectory` can change the vision, non-goals and objectives. A list of more than 10,000 objectives gets `ROADMAP_TOO_LARGE`.

The provider cannot tell whether a project already has a roadmap. The host must check before it saves this one.

## Delete a step

`delete_step` takes `stepID` and returns `baseRevision` and `deletedStepID`. It refuses with `STEP_IN_USE` while another step depends on the step, and names up to five of them.

- **Delete the idea too.** If the saved roadmap has an idea with the same ID, the host must remove both. Otherwise every later request gets `INVALID_PARAMS`.
- **Remember the ID.** Send every deleted ID as `deletedStepIDs` with `upsert_step`, so that a new step never gets one. The provider keeps nothing between requests.

## Edit the vision, non-goals and objectives

`edit_trajectory` replaces all three. Its `command` holds the complete new values.

| `command` field | Value |
| :--- | :--- |
| `vision` | Text, which can be empty |
| `nonGoals` | A list of texts. The list can be empty, but its items cannot. |
| `objectives` | A list of objectives in their new order, each with a `title` |

- **Keep an objective** by sending its `id`. Its title can change.
- **Add an objective** by leaving out `id`. The provider gives it a new one.
- **Remove an objective** by leaving it out of the list. This gets `OBJECTIVE_IN_USE` while any step names it, even a shipped step.
- **Remember removed IDs.** Send them as `deletedObjectiveIDs`, so that a new objective never gets one.

The result holds `baseRevision` and the three new values. Its objectives have the same format as in a `load_workspace` result.

## Import Northstar files

`import_roadmap` turns the text of three files into a roadmap. The host reads the files, because the provider opens none. By default, they are on the `northstar-roadmap` branch.

Every field is required, and any other field is an error.

| Request field | Value |
| :--- | :--- |
| `repoPath` | The project's path |
| `repoSlug` | `owner/name`. The marker and the registry must name the same repository. |
| `revision` | The number that the host gives the new roadmap, from 0 |
| `branch`, `sha` | Where the host read the files. All three must come from this commit. |
| `marker` | The text of `.northstar/store.json` |
| `registry` | The text of `Roadmap-Registry.md` |
| `trajectory` | The text of `Trajectory.md`, or empty text if there is none |

The result has the same format as a `load_workspace` result. This is where its values come from:

| Roadmap field | Source |
| :--- | :--- |
| Objectives | `Trajectory.md`, or the registry's `north_stars` if the trajectory has none |
| Vision, non-goals and decision triggers | The matching sections of `Trajectory.md` |
| Steps | Every step in the registry |
| Effort | XS, S, M, L and XL become 1 to 5 |
| Impact | Low is 1, Medium is 3, High is 4 and Transformative is 5 |
| Ideas | Steps with the `idea` status |
| Agent positions | The step's `consensus` votes that are not empty |
| Idea needs a person | The `consensus` verdict is `split-needs-human` |
| Verified criteria | Always empty, because the files do not record them |
| Wiki state | Always `unavailable`, because the files do not record it |

**Keep the original files too.** The contract has no place for some fields, such as rationale, risk, tags and shipped evidence.

Files that cannot be read, name another repository or repeat an ID get `INVALID_PARAMS`. So does a YAML list inside another list, because no registry field needs one.

## Draw a panel

`render_panel` lays out one screen of the saved roadmap. It changes nothing. The host draws the panel and sends a request when a person uses a control.

| `view` field | Value |
| :--- | :--- |
| `screen` | `roadmap`, `step`, `objectives` or `ideas` |
| `page` | The page to show, from 0. A page past the end shows the last page. |
| `pageSize` | Rows on a page, from 1 to 16 |
| `stepID` | The step to show. Only the `step` screen needs it. |

The result has these fields:

| Result field | Value |
| :--- | :--- |
| `panel` | The tree of rows, labels, lights, texts, buttons and choices |
| `page`, `pageCount` | The page shown, and how many there are |
| `actions` | The exact request for each button, and for each option of a choice |
| `baseRevision` | The roadmap's revision |

- **Add the missing fields before you send an action.** These are `repoPath`, the saved roadmap, any facts, and `actor`. Set `actor` to `human` only when a person used the control.
- **Two actions are for the host alone.** When `facts.github` is present for the project's repository, the panel offers one `sync_github` action with `{}` to open the host's sync review, and `open_url` actions for safe `https://github.com/` pages inside the repository or its readable board. Links outside those rules stay plain text. Without `facts.github`, the panel shows one plain offline notice and offers neither action.
- **Shipping can still be held back.** The panel shows live GitHub issue state, board status and iteration, sub-issue progress, linked pull requests, release evidence, and drift notes from `facts.github`, but it still offers "Mark shipped" when all criteria are verified even if the linked issue is open. `verify_ship` then keeps the status.
- **Long text is shortened.** A label holds 240 bytes and a text holds 4,000 characters. Control characters and invisible marks are removed.
- **A very long step opens without edits,** because each edit repeats the whole step. The panel says so. This starts at about 90 KB.

## Plan a GitHub sync

`plan_github_sync` compares the saved roadmap with GitHub. It changes nothing. The host reads GitHub, shows the plan to a person, and makes the changes that the person approves.

| Request field | Value |
| :--- | :--- |
| `roadmap` | The saved roadmap |
| `facts.github` | What the host just read: issues, the chosen board and releases |
| `synced` | What both sides had after earlier syncs. The host saves it from `agreed`. |
| `answers`, `actor` | A person's answers to earlier decisions, each with the decision's issue and options. They need `actor` set to `human`. |

| Result field | Value |
| :--- | :--- |
| `changes` | Writes to GitHub, each with the expected old value and a lasting ID |
| `updates` | What the roadmap takes from GitHub, in the format of changed steps |
| `decisions` | Questions for a person. Neither side of a step changes until all its questions have answers. |
| `agreed` | What both sides already have, to save as `synced` |
| `skipped` | What was left alone, and why |
| `baseRevision`, `observedAt` | The roadmap's revision, and when the host read GitHub |

### Which side wins

Status, tier, horizon, effort and dependencies are compared with `synced`.

- **Only one side changed:** the other side follows.
- **Both changed, or there is no earlier value:** GitHub wins. For dependencies, the additions and removals of both sides are combined. Without an earlier value, none is removed.
- **GitHub changed a pinned, blocked, parked or shipped step:** a person decides.
- **GitHub shows two different new values:** a person decides. An example is a label that differs from the board.
- **Exit criteria:** the roadmap wins. Only the text between the `northstar:criteria` markers changes. An issue without those markers keeps its text.

When the roadmap takes a value from GitHub, the update also sets `humanPin`. Agents can then no longer change the step, and each later GitHub edit to it becomes a question. Linking an issue does not pin the step.

GitHub never ships a step. A closed issue or a Shipped status is reported as `needs-evidence`, and `verify_ship` still decides. After a step ships, the plan closes its issue.

A board can call shipped work Done. The plan treats Done like Shipped. If the board has both options, the plan writes Shipped. The command-line sync follows the same rule.

### What a plan never does

- It treats nothing as empty because it could not be read. Such a field is reported in `skipped`. If `unread` names `labels`, `item`, `blockedBy`, `criteria` or the `board`, that field counts as unread, even if the request also holds a value for it.
- It leaves a step alone when its issue shares a board item with another issue. The step is reported as `ambiguous`.
- It uses an answer only for the same issue and the same options. Otherwise, it asks again.
- It matches a linked issue by repository and number. A step without a link finds an issue in the project's repository by its marker, and only if the issue has the `roadmap:step` label.
- It creates an issue only when `issuesComplete` is true.
- It removes only standard labels of the families `tier`, `horizon` and `status`. Other labels and blockers stay.

### What the host must do

1. **Leave out a field that it could not read,** and give the reason in `unread`. An empty list means that GitHub has no value.
2. **Send only issues that matter:** those that a step links to and those with a step marker. A request holds about 600 steps with short texts and their issues.
3. **Read each target again before a write.** If it already has the new value, the write is done. If the expected value is different, stop and plan again.
4. **Write to GitHub first.** Approve a step's `changes` and `updates` together. Apply its update only after all its changes are done. Otherwise, an old value that is left on GitHub looks like a new edit, and the next plan asks a person about it.
5. **Send all answers for a step together.** Keep each answer until the step has no open question. The plan does not remember earlier answers.
6. **Apply the updates as one edit,** and only while `baseRevision` is still the saved revision.
7. **Read GitHub again after the writes, then plan again.** Save `agreed` from the new plan. A partly failed sync continues the same way, because a new plan holds only what is missing.

Priority, dates, iterations, assignees, milestones, linked pull requests and releases are facts only. A saved step has no field for them, so the plan never changes them.

## How the engine runs without Node

The binary holds the engine's own modules from `lib/core`. The build removes only their TypeScript types. QuickJS, a small JavaScript engine written in C, runs them inside the process.

| File | Purpose |
| :--- | :--- |
| `native/main.swift` | Reads the request, checks its size and writes the reply |
| `native/bridge.c` | Starts QuickJS with a 64 MiB memory limit and a 4 MiB stack, and loads the modules |
| `native/roadmap-provider.mts` | Reads requests and envelopes, and applies the size limit |
| `native/roadmap-contract.mts` | Holds the contract's types and checks every input |
| `native/roadmap-operations.mts` | Runs the fourteen operations with the engine's rules |
| `native/github-sync.mts` | Compares the roadmap with GitHub and plans the changes |
| `native/roadmap-import.mts` | Converts Northstar files into a roadmap |
| `native/roadmap-panel.mts` | Lays out one screen of the roadmap as a panel |
| `native/quickjs-host.mts` | Adds numeric sorting of objective IDs, which QuickJS lacks. It refuses any other text comparison |

## Update QuickJS

`native/vendor/quickjs/` holds QuickJS-ng 0.18.0 and its MIT licence, unchanged. The build stops if a file does not match its pinned SHA-256 digest.

QuickJS runs only the embedded modules. Requests are parsed as JSON and never run as code. Still, watch its [security advisories](https://github.com/quickjs-ng/quickjs/security/advisories).

To update it:

1. Download `quickjs-amalgam.zip` from the new release and check its published digest.
2. Replace `quickjs-amalgam.c`, `quickjs.h` and `LICENSE`.
3. Update the version, commit and digests in `native/build.mts`.
4. Run the tests on a Mac.

## Test the provider

```sh
node --test test/roadmap-provider.test.mts test/native-provider.test.mts
```

`npm test` also runs the smaller import and panel tests. These two files send every request type to the binary and to the engine in Node, then compare the bytes. They repeat this for 3,500 generated requests and for roadmaps close to the size limit. They also check that memory stays below 128 MiB. All test data is invented.

The native tests allow 2 seconds of CPU and 3 seconds in total. To repeat them in the host's sandbox, set `NORTHSTAR_HOST_PROFILE` to a profile file that defines `WORKER`. Keep that file outside this repository.

Native tests are skipped, with a reason, without macOS and the pinned Swift version. CI runs on Linux, so run them on a Mac before you change `native/` or the matching rules in `lib/core`.
