**Agent = Model + Harness.** A powerful harness is the production-grade software infrastructure surrounding a (stateless) LLM that turns it into a reliable, long-running agent capable of multi-step work. Research across production write-ups, academic surveys (mapping 170+ projects), and real systems (Claude Code, LangChain agents, OpenCode, etc.) converges on the same insight: harness design frequently moves the needle more than model choice alone.[](<https://harness-engineering.ai/blog/agent-harness-architecture-how-the-system-works-under-the-hood/>)[](<https://blog.langchain.com/the-anatomy-of-an-agent-harness/>)

Skipping layers produces predictable failures (infinite loops, context rot/hallucinations, silent tool failures, confident wrong answers, runaway cost, or undebuggable degradation). Below is a synthesized, detailed layer-by-layer structure based on the strongest public sources (5-layer production architecture, ETCLOVG 7-layer taxonomy from CMU/Yale/Amazon-led surveys, LangChain anatomy, Arize components, and practical designs).

### Recommended Layered Architecture (Bottom-Up / Structural → Control Plane)

**Layer 1: Model Interface (Foundation)**  
Model-agnostic wrapper. Abstract provider differences (message formats, tool-calling schemas, streaming, cost).  
- Why: Portability and cost hygiene. Single-provider coupling is a known business risk.  
- Best practices: Own the interface from day one; support easy swapping; track tokens/latency per call.

**Layer 2: Orchestration / Lifecycle / Control Loop (E + L)**  
The engine that decides when to call the model, what to do with the output, and when to stop. Core is typically a ReAct-style while loop or state machine.[](<https://harness-engineering.ai/blog/agent-harness-architecture-how-the-system-works-under-the-hood/>)  
- Components: Execution loop, explicit termination conditions, hard step budget (commonly 20–50 steps), decision router (tool / ask / answer / escalate), states (planning → executing → evaluating → recovering → completing), continuation hooks (e.g., Ralph-style re-injection of progress).  
- Patterns: Start with single-agent loop. Escalate to orchestrator-workers (max ~2 levels) or linear pipelines only when needed. Support sub-agent spawning with isolated contexts.  
- Failure without it: Infinite loops or aimless running.  
- Build tip: Bound everything; use plan files or progress artifacts for long-horizon work.

**Layer 3: Context Management (C)**  
Curates exactly what the model sees each turn. Context is the scarcest resource; “context rot” degrades reasoning as the window fills.[](<https://harness-engineering.ai/blog/agent-harness-architecture-how-the-system-works-under-the-hood/>)  
- Components: Dynamic system-prompt assembly (role, constraints, tools, format); conversation history (sliding window, selective retention, summarization); retrieval pipeline (RAG, files, APIs with relevance scoring); token budget allocation and monitoring; progressive disclosure via skills (load full instructions only when needed); compaction and large-result offloading.  
- Best practices: Keep system prompts relatively concise and point to real docs; inject project context (e.g., AGENTS.md / MEMORY.md style) selectively; prefer structured skill schemas over flat dumps.  
- Failure without it: Hallucinations, lost state, degraded performance.

**Layer 4: Tooling / Action Integration (T)**  
Connects the agent to external systems and actions.[](<https://harness-engineering.ai/blog/agent-harness-architecture-how-the-system-works-under-the-hood/>)  
- Components: Precise tool definitions (function, params, returns, when to use); parameter validation before execution; response normalization + robust error handling; rate limiting / queuing / backoff; standardized protocols (MCP preferred for tools; A2A for inter-agent where latency allows).  
- Best practices: Prefer a small, high-quality set of general-purpose tools (bash/code execution, filesystem, search) over dozens of narrow ones. Let the model write small scripts for rare needs. Use skill injection to gate tool exposure.  
- Failure without it: Silent cascading tool-call failures.

**Layer 5: Execution Environment / Sandbox (E)**  
Isolated runtime where agent-generated code and actions actually run.[](<https://www.linkedin.com/pulse/designing-harness-agenticsystem-chinwendu-enyinna-frune>)  
- Components: Containerized or microVM sandboxes, pre-configured runtimes/packages/tools (Git, test runners, browsers for research agents), OS-level permission models, network and filesystem limits.  
- Best practices: Provision on demand, reuse within a session, clean up aggressively. Do **not** let the agent bootstrap its own environment. Treat as the blast-radius control.  
- Failure without it: Host compromise or non-reproducible runs.

**Layer 6: State, Memory & Persistence**  
Durable storage that outlives any single context window or session.  
- Components: Filesystem workspace (with Git for versioning, branching, rollback); append-only session logs (e.g., JSONL); cross-session memory files (progress, AGENTS.md-style notes); checkpoints.  
- Best practices: Offload large tool outputs and intermediate results to files; reconstruct context from artifacts on resume; use shared files for human–agent or multi-agent collaboration.  
- This layer is what enables true long-horizon work.

**Layer 7: Verification & Evaluation (V)**  
Validates outputs and trajectories so wrong results are not delivered with confidence. Catches a large fraction of silent failures.[](<https://harness-engineering.ai/blog/agent-harness-architecture-how-the-system-works-under-the-hood/>)  
- Components: Tool-call verification (schema, bounds, success); output checks (format, relevance, hallucination detectors); trajectory evaluation; confidence thresholds that trigger human review; deterministic retry/fallback logic; self-verification loops (run tests, inspect logs, iterate); golden datasets and continuous eval pipelines.  
- Best practices: Mix code-based checks (tests, linters, schemas) with model-based graders. Enforce via hooks rather than pure prompts. Combine automated metrics with human-verified sets.  
- Failure without it: Confident delivery of incorrect results (often 3–15% of tool calls fail silently without explicit errors).

**Layer 8: Safety, Permissions & Governance (G)**  
Hard constraints and accountability.  
- Components: Least-privilege modes, scoped credentials, human-in-the-loop approval tiers for sensitive actions, input/output guardrails, policy enforcement, audit logs, RBAC.  
- Best practices: Defense-in-depth. High-stakes actions require explicit approval. Prefer declarative policies over prompt-only rules.

**Layer 9: Operations, Observability & Cost Control (O)**  
Makes the system monitorable, cost-bounded, and recoverable.[](<https://harness-engineering.ai/blog/agent-harness-architecture-how-the-system-works-under-the-hood/>)  
- Components: Structured traces of every model/tool/sandbox step (OpenTelemetry-friendly); token/cost budgets at request/session/daily levels with circuit breakers; alerting and runbooks; graceful degradation; continuous production sampling against evals.  
- Best practices: Instrument everything from day one—non-deterministic failures are otherwise undebuggable. Multi-agent setups can consume ~15× tokens; enforce budgets ruthlessly.  
- Failure without it: Runaway cost, silent degradation, impossible debugging.

### How to Build It in Practice
- **Start simple**: Single-agent loop + context management + a few tools + basic sandbox + filesystem. Add verification and observability early for any real use.  
- **Incremental hardening**: Layers 1–6 get you a working agent; 7–9 make it production-grade. Surveys show observability and governance are relatively thin in open source and stronger in commercial platforms.  
- **Key engineering realities**: Harness work is often 2–3× the effort of the core agent logic. Tools + verification dominate. Use frameworks (LangGraph, etc.) for early layers; customize verification/ops for your domain.  
- **Multi-agent**: Treat as an extension of orchestration (isolated contexts, clear handoffs, limited depth). Avoid deep nesting.  
- **Guides vs Sensors** (Thoughtworks framing): Guides (CLAUDE.md-style files, skills, specs) steer *before* action; sensors (tests, linters, second-agent review) check *after*.

This structure matches the convergent best practices from production architectures, the ETCLOVG taxonomy, and real harnesses used in coding agents and enterprise systems. Implement the structural layers first for capability, then the control-plane layers for reliability and safety. The result is a system that can run for many steps, recover from errors, stay within budget, and produce verifiable outcomes rather than cheerful but incorrect summaries.