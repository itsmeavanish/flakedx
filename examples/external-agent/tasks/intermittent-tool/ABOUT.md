# Intermittent tool, an external Agent

The publish tool is down about three times in ten, by the child seed it is given. The Agent's Model is sound, so only the tool's own draw can vary a Run's Outcome.

An external-Agent Task: the Agent is `agent/scripted-agent.mjs`, a program that speaks FlakeDx's protocol and decides as a Model would from the draw seed it is given; its tools are `agent/tool-runner.mjs`. Both are copies of the files in `examples/external-agent/`, and a test keeps them identical. The expected Diagnosis is in the manifest.
