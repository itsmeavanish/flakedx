---
status: proposed
---

# Pin only opaque tool responses; rebuild state from snapshots

The alternative was to pin the whole Environment: serve file reads from a tape and never touch a real disk. That would hide real state bugs and make Workspace tools untestable.

We decided that Workspace tools always execute against the real sandbox in every experiment. Only opaque tools are served from the Cassette when the Environment is pinned. The Cassette records the workspace state before and after each opaque call, and a Cassette hit restores the recorded state change; a miss executes the call live and records it. The Verifier is never pinned.

Snapshots are not a rejected alternative here. They are the mechanism: they are cheap because workspaces are small, and they are what makes Verifier replays, Scripted replays and Probes start from the right state.

## Consequences

- A flaky Verifier stays visible in every experiment, which is how it gets recognised. Playback therefore checks observations and state digests only, never the Verifier's verdict.
- "Frozen world" means frozen answers from opaque tools, not a frozen disk.
- A frozen world can still surprise the Model when it asks something never asked before.
