---
description: "Keep Northstar development and each destination repository strictly separate"
mode: always
priority: 5
---

# Repository isolation

Treat Northstar and every repository that uses it as separate workspaces, even when they share an owner or are public. Apply this boundary to every agent, tool, automation and handoff.

- **Work in one repository at a time.** Run Northstar from the destination workspace with the destination's own inputs. Before reading or writing, verify the working directory, Git remote, authenticated account and intended GitHub owner/repository. Verify the target branch, Wiki, issue or linked project before publishing. Stop the operation if the targets disagree or are ambiguous.
- **Keep destination information out of Northstar.** Never bring destination identities, URLs, paths, code, configuration, product details, roadmap data, screenshots, logs or other artifacts into Northstar. This includes untracked files, prompts, memory, fixtures, tests, documentation, commits, issues, pull requests and releases. Renaming or redacting a real example does not make it a synthetic fixture.
- **Keep Northstar development out of destinations.** Deliver only the requested Northstar outputs derived from that destination's own context. Never copy Northstar development files, rules, internal discussions, test data or another repository's information into the destination. Keep sessions, caches, temporary files and agent messages scoped to their repository.
- **Separate defect fixes from destination work.** While operating on a destination, change Northstar only to resolve a confirmed Northstar defect. Reproduce the general failure in a separate Northstar task and branch using entirely invented inputs. Fix and test it there. Resume destination work in its own context using the corrected tool. Keep destination-specific requests and workarounds in the destination.
- **Check both directions before each write.** Inspect the complete diff or outgoing payload, including metadata and links. Block any transfer of unrelated repository information. If a leak has already occurred, stop further propagation and report it privately without repeating the exposed content.
