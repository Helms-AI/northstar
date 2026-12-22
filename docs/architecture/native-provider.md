---
type: Architecture
title: Native Roadmap Provider
description: How to build and test the self-contained, read-only macOS provider that answers roadmap requests with invented data.
status: draft
tags: [architecture, spi, provider, quickjs, macos]
generated:
  by: northstar/0.5.7
  at: "2026-12-22T13:00:00Z"
stale_after: "2027-06-20T13:00:00Z"
---

# Native Roadmap Provider

`native/` builds one macOS binary that offers `load_workspace` from `@helms-ai/northstar-roadmap@1`. Use it to prove that a host can load a second, independent roadmap provider. It contains invented data only. It never reads a real roadmap, and it is not part of the installed plugin.

## Build the provider

You need macOS, Node 24 and Apple Swift 6.4.2. The build stops if the Swift version differs, because a different compiler can produce different bytes.

```sh
node native/build.mts --identity identity.json --out <new directory>
```

The host's plugin owner supplies the identity file. Lifecycle replies repeat these values exactly.

```json
{
  "pluginID": "example.roadmap",
  "version": "1.0.0",
  "offers": [
    {
      "id": "northstar-engine",
      "contract": "@helms-ai/northstar-roadmap@1",
      "contractVersion": "1.0.0",
      "operations": ["load_workspace"]
    }
  ]
}
```

The same source, identity file and toolchain give the same bytes from any folder. The toolchain includes the macOS SDK, which the build does not check. The tested pair is Swift 6.4.2 with macOS SDK 27.2 (26B118). The output is a universal, ad hoc signed binary for macOS 14 or later.

## Requests and replies

The process reads one JSON object, writes one reply and exits. Input and output can each hold at most 65,536 bytes.

| Input | Reply |
| :--- | :--- |
| Direct SPI 0.2 `load_workspace` for `/fixture/alpha` or `/fixture/beta` | The workspace |
| Any other contract operation sent directly | `DENIED`, because the provider is read-only |
| An operation the contract does not have, sent directly | `UNSUPPORTED_OP` |
| Direct `load_workspace` with a `repoPath` that is missing or not a string | `INVALID_PARAMS` |
| The same `load_workspace` request in a `workshop-worker@1` envelope | The envelope, with the reply in `text` |
| `workshop-lifecycle-probe@1` handshake or health | The challenge plus the build identity |
| Anything else, including every invalid `workshop-worker@1` request | Exit code 64 and no output |

The contract scores impact from 1 to 5, but the engine has four levels. Low is 1, Medium is 2, High is 4 and Transformative is 5. Effort maps directly from XS (1) to XL (5).

## How the engine runs without Node

The binary holds the engine's own modules from `lib/core`. The build removes only their TypeScript types. QuickJS, a small JavaScript engine written in C, runs them inside the process.

| File | Purpose |
| :--- | :--- |
| `native/main.swift` | Reads the request, checks its size and writes the reply |
| `native/bridge.c` | Starts QuickJS with a 64 MiB memory limit and loads the modules |
| `native/roadmap-provider.mts` | Checks requests and calls the engine rules |
| `native/disposable-workspaces.mts` | Holds the invented data |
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

The tests send every request type to the binary and to the engine in Node, then compare the bytes. They repeat this for 2,000 generated roadmaps. They also check that memory stays below 128 MiB.

The native tests allow 2 seconds of CPU and 3 seconds in total. To repeat them in the host's sandbox, set `NORTHSTAR_HOST_PROFILE` to a profile file that defines `WORKER`. Keep that file outside this repository.

Native tests are skipped, with a reason, without macOS and the pinned Swift version. CI runs on Linux, so run them on a Mac before you change `native/` or the matching rules in `lib/core`.
