---
type: Architecture
title: Native Roadmap Provider
description: How to build and test the self-contained, read-only macOS provider that answers roadmap requests with invented data.
status: draft
tags: [architecture, spi, provider, swift, macos]
generated:
  by: northstar/0.5.7
  at: "2026-12-21T04:00:00Z"
stale_after: "2027-06-19T04:00:00Z"
---

# Native Roadmap Provider

`native/` builds one macOS binary that offers `load_workspace` from `@helms-ai/northstar-roadmap@1`. Use it to prove that a host can load a second, independent roadmap provider. It contains invented data only. It never reads a real roadmap, and it is not part of the installed plugin.

## Build the provider

You need macOS, Node 24 and Apple Swift 6.4.2. The build stops if the Swift version differs, because another compiler can produce different bytes.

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
| The same `load_workspace` request in a `workshop-worker@1` envelope | The envelope, with the reply in `text` |
| `workshop-lifecycle-probe@1` handshake or health | The challenge plus the build identity |
| Anything else | Exit code 64 and no output |

The contract scores impact from 1 to 5, but the engine has four levels. Low is 1, Medium is 2, High is 4 and Transformative is 5. Effort maps directly from XS (1) to XL (5).

## Why the rules exist twice

The provider must run without a JavaScript engine, so it cannot use the engine's TypeScript directly. `native/Engine.swift` therefore repeats the rules for merging proposals, protecting pins, validating, ordering and scoring.

`lib/core` stays the source of truth. `native/reference-provider.mts` answers the same requests with the real engine rules. Tests compare both versions on every request type and on 2,000 generated roadmaps.

The Swift rules cover only `update`, `defer` and `promote` proposals for existing steps. They do not cover completion or new steps. The build stops if the invented data needs more.

## Test the provider

```sh
node --test test/roadmap-provider.test.mts test/native-provider.test.mts
```

The native tests allow 2 seconds of CPU and 3 seconds in total. To repeat them in the host's sandbox, set `NORTHSTAR_HOST_PROFILE` to a profile file that defines `WORKER`. Keep that file outside this repository.

Native tests are skipped, with a reason, without macOS and the pinned Swift version. CI runs on Linux, so run them on a Mac before you change `native/` or the matching rules in `lib/core`.
