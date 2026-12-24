# FlakeDx devlog

## 2026-12-24 — ticket 06: the Groq day-one experiment

`npm run smoke:groq` ran twice against the real Groq free tier (two of the
three requests the day allowed; the third stays unspent). Both runs made
exactly one non-streaming request with one tool declared, on
`openai/gpt-oss-20b`, and both returned a usable decision:

- run 1: `text: "ok"`, usage 135 input + 23 output, `stopReason: end`
- run 2: `text: "ok"`, usage 135 input + 17 output, `stopReason: end`

The body shape is accepted as built: `max_tokens: 1024`,
`reasoning_effort: "low"`, `tools` with `tool_choice: "auto"`, no
`temperature`, nothing streamed. The preset's wire format needs no change.

What a real response's headers actually show:

```
x-ratelimit-limit-requests: 100
x-ratelimit-limit-tokens: 8000
x-ratelimit-remaining-requests: 99   (then 98)
x-ratelimit-remaining-tokens: 7634   (then 7664)
x-ratelimit-reset-requests: 14m24s  (then 28m48s)
x-ratelimit-reset-tokens: 2.745s    (then 2.52s)
```

Reading them:

- **rpd 100 confirmed.** `limit-requests` is 100, `remaining-requests`
  decremented once per request and matches the local ledger exactly, and
  `reset-requests` counts down in minutes — a daily window, not a per-minute
  one.
- **tpm 8000 confirmed.** `limit-tokens` is 8000 and `reset-tokens` counts
  down in seconds — the per-minute token window.
- **rpm 10 not visible.** No per-minute request header exists on a success;
  the only request limit the headers name is the daily 100. Whether a hidden
  per-minute request cap exists is unknowable until a 429 is provoked, which
  is not worth an allowance to do. The preset keeps rpm 10 as the documented,
  conservative value: the limiter's capacity-one bucket paces one request per
  6 s, which cannot breach any per-minute cap, hidden or not. If a future
  live run shows a 429 naming an RPM limit, correct the preset then.
- The headers Groq sends (`x-ratelimit-reset-requests: 14m24s` style) are not
  parsed by the client: a 429's `retry-after` header and its body's "try again
  in Ns" are the waits the taxonomy reads, and the headers' own reset format
  is only evidence.

One apparatus bug found by the smoke itself: calling `process.exit(0)` on
Windows races libuv's closing of the keep-alive socket and can trip
`Assertion failed: !(handle->flags & UV_HANDLE_CLOSING)` *after* everything
succeeded, turning a passing smoke into exit 127. The script now ends by
draining the event loop with `process.exitCode` instead. Recorded here
because the same trap waits for any future script that exits with a socket
recently closed.

## 2026-12-25 — the first live `diagnose`, and the bug it found

After ticket 07 merged, `flakedx diagnose examples/hello-live --k 1` ran the
whole chain live for the first time (CLI → Groq → agent → tape → report).
Three Samples in a row came back **Void, reason `unparseable-body`**, and the
three-consecutive-Voids guard aborted the Diagnosis exactly as the taxonomy
says.

The tape showed a well-formed request (messages, tool schemas). One probe
request reproduced the response: Groq's gpt-oss models answer a tool call
with **no `content` key at all** — OpenAI always sends `content: null` —
plus a `reasoning` field. The parser required `content` to be a string or
null and voided on `undefined`.

Fix, test-first: the observed body is now a fixture in the parser tests
(content omitted, `reasoning` present, real usage figures), and a missing
`content` reads as null (`text: content ?? null` keeps the port's
`string | null`). Suite 371.

What the incident is worth: the local-server tests in ticket 06 could not
have found this, because we authored every stub body ourselves and wrote
`content: null` out of OpenAI habit. The provider differs from the habit in
exactly one omitted key. Four live requests (three voids + one probe) bought
the whole class of provider-shape bugs: the fixture now pins the real shape.

Cost so far today: 5 of 100 requests (3 voided runs, 1 probe, and the rerun
below).

The rerun, after the fix: **the first live Run passed.** k=1, 2 requests,
740 tokens, 6.8 s — gpt-oss-20b called `write_file`, the verifier confirmed
`note.txt`, exit 0. Total spent today: 6 of 100.

