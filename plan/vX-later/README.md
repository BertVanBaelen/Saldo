# vX · Later, not scheduled

Ideas that are parked on purpose, with the thinking so far, so it is not lost. None of this has a version, phases or a plan. The AI add-on that makes some of it possible is analysed separately.

## MCP server, read-only (parked 15 Dec 2026)

**Idea.** An outside AI app (for example Claude Desktop) asks questions about the household budget through the Model Context Protocol. The user wants it only if it can be made extremely safe. Its security is the developer's responsibility (user decision, 15 Dec 2026); that is different from the AI add-on, where the installer owns the configuration.

**What the analysis found.**
- Saldo has no API tokens today: sign-in is a cookie device session with an e-mail code. An MCP server needs a new credential: per user, read-only, revocable, seeing only that user's accounts through `account_access`, with its own rows in the privacy suite (`server/internal/server/privacy_test.go`).
- Read-only protects Saldo, not the data. Whatever the AI app reads goes to that AI's provider.
- Counterparty and communication text is written by strangers. An AI client that also has other tools (web, mail) could be steered by it. Return it as data and consider leaving the communication out.
- Reach: Home Assistant network only, or also through Cloudflared, is undecided. Anything on the public domain is a new attack surface.
- Still unanswered: which two or three questions the user would ask, and from which AI app. That decides the tools, the transport and the data.

## Chatbot inside Saldo (idea, 15 Dec 2026)

- **No MCP needed.** Saldo is the host: it sends the question and a list of tools to the model (function calling) and runs the requested tool itself, as the signed-in user.
- **Build the tools once**, internally, on the existing report code (spending per category, forecast, transaction search). The chatbot calls them directly; an MCP server would later be a thin layer with a token around the same tools.
- **Different data than the categoriser.** Real amounts go to the model. With the AI add-on on a cloud provider that means they leave the house, so a chat needs its own policy (local only, or aggregates only). A small local model is weak at tool calling and arithmetic.
- The AI add-on should leave room for a second endpoint next to classification. It is not built.
