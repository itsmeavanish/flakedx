# Model stochasticity, an external Agent

The tools are sound. About three times in ten, by the Agent's own draw seed, its Model gets the sum wrong.

An external-Agent Task: the Agent is `agent/scripted-agent.mjs`, a program that speaks FlakeDx's protocol and decides as a Model would from the draw seed it is given; its tools are `agent/tool-runner.mjs`. Both are copies of the files in `examples/external-agent/`, and a test keeps them identical. The expected Diagnosis is in the manifest.
