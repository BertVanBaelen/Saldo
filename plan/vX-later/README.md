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

## Considered and not chosen: an internal-only MCP that the AI add-on calls (15 Dec 2026)

**Idea (user).** Build an MCP server that is only reachable inside Home Assistant, and let the AI add-on call it, now for categorising and later for a chatbot.

**Verdict.** Not for the categoriser. Reasonable for a chatbot later, but as an internal tool layer in Saldo, with MCP as a possible thin front on top of the same tools.

**Why not for categorising.**
- **Push vs pull.** Today our code decides what the model sees: masked counterparty, masked communication, the allowed categories. With an MCP the model decides what to fetch, within what the tools allow. Counterparty and communication text is written by strangers, so a prompt-injection in it could steer what a model asks for. The classifier has no tools and nothing to steer.
- **No gain.** The question "which category fits this row" needs nothing beyond what is already in the request. Tools only add calls, cost, latency and less predictable answers.
- **The answer stays checkable.** One fixed question and one closed list of answer IDs (plus `none`) lets us reject anything else. A tool loop has no such single check.

**Why "internal only" does not settle the security.**
- On Home Assistant every add-on can reach every port on the internal network, so a shared secret is needed anyway (the gateway already has one, minimum 16 characters).
- The hard part is whose data the model may see. Saldo has no per-user tokens, and Partner must not see what the owner sees. That scoping through `account_access` is the same work whether the server is internal or public.

**Who runs the loop.** A model never calls a tool itself; something must call the model, run the requested tool and feed the result back.
- *Loop in `saldo-ai`:* the add-on would need access to Saldo (a credential and an identity for the asking user). That reverses the current design, where the add-on has no database access and no knowledge of users.
- *Loop in Saldo (preferred):* Saldo is the host. `saldo-ai` stays a plain relay to the model, and the tools run in Saldo as the signed-in user. They need not be MCP at all.

**If an external AI app is wanted later,** add an MCP front end over the same internal tools, with its own per-user read-only revocable token and rows in the privacy suite (see the MCP section above).
