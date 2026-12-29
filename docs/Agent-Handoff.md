# Assignment and handoff

Use a local record for substantive work. Include only synthetic examples and public-safe details in Git. This template does not grant access.

## Assignment

- Task and scope revision, issue or local reference, base, branch, candidate if known
- Outcome, exclusions, allowed endpoint and affected surfaces
- Owner, role, permitted files and tools, dependencies and next recipient
- Acceptance IDs with starting state, action, observable result and one failure case
- Budget, stop condition and escalation owner

## Brainstorming and design record

### Mobile map preview

The first Android and iPhone Duo prototypes put activity beside the canvas. A visible cut at the fold made it hard to follow a branch. The revised brief prioritizes a continuous map, fixed-size cells, one live session and accessible controls. Codex proposed a single camera with overlays that fade while panning. Claude Code proposed shifting only the focus when it would be occluded. Antigravity placed playback in the safe corner. The interaction review proposed a subtle fade at the outer edges. Codex combined these options and kept automatic activity expansion only for tabletop posture. A physical hinge can still obscure a peripheral cell.

The first iOS coding pass timed out after writing a partial change. Codex took over, consolidated geometry handling and verified both iOS build targets. See [posture checks](Foldables.md) for simulated acceptance and the remaining hardware evaluation.

For each brief, keep a short local record. Use only public-safe summaries.

- Brief revision, shared criteria and constraints
- Codex option and trade-off
- Claude Code option, feasibility and risk
- Antigravity option, design detail and trade-off
- Missing contributions and retry status, if any. Leave the decision pending until all three have contributed.
- Codex final choice, disagreement, rationale, acceptance check and authorized next step

## Decision and return

- Alternatives, dissent, chosen contract, rationale, backward compatibility and recovery
- Changed files, remaining risks and any transfer of write ownership
- For each AC, record candidate SHA, command or observation, environment, evidence type, result and artifact
- State independent or self-review, open findings with priority and recheck status
- Stop at the authorized stage. Report what changed, what is blocked and the next action

## Worked example

A synthetic Claude background task finishes after a later request begins. The lead assigns the parser to one writer and fixture tests to another, with the graph contract unchanged. Only the integration owner regenerates the plugin copy.

| Check | Expected result | Evidence to collect |
| --- | --- | --- |
| AC-01 | Late notification attaches to the first request | Compare both snapshots and tool-use IDs |
| AC-02 | A launch without a return stays pending | Count zero return edges before notification |
| AC-03 | Filtering to Codex omits this Claude session | Evaluate the isolated collector fixture |

Keep these cases pending until measured. If a changed identifier makes AC-01 fail, return the case to the collector owner. Record the new request revision before reusing any evidence. If the user asked only for investigation, stop after describing the discrepancy.

### Team application review · RC-01–14

The approved implementation keeps the composer reachable, separates task context and requires an up-to-date project-wide confirmation before changing call state. The scope is the standalone Mac workbench on preview/team-workbench-v6, based on 2cc81dd and its Beta 4.5 candidate. Local commit only.

Claude Code proposed bounding the overlay against the composer and testing a change to the second job. Antigravity proposed reserving the measured input height and retaining review state in memory. Both identified the extra confirmation cost when any job changes. Codex chose to collapse the overview at the narrow breakpoint and reserve space when reopened. A higher stacking order alone would hide part of the overview. Keep six inactive scopes per window to limit memory. No draft text crosses the native bridge.

| Area | Acceptance evidence | Remaining checks |
| --- | --- | --- |
| RC-01, 02, 04 | team-workspace checks send hit testing through 820 px, floating query across 1200 px, A/B/A tab isolation and scroll restoration | Native PDF page retention |
| RC-03, 05 | Lifecycle and preview tests cover changed jobs, simulated tools and scope. Browser tests cover draft detection and offline creation | Interactive paid session restart |
| RC-06, 07 | Home and monitor smoke checks, pending work selected in the browser fixture | Production device feeds |
| RC-08, 09, 10, 11 | Workspace and composer checks cover members, queued work, history, settings, IME and example files | Verify installed tools in a second environment |
| RC-12, 13 | Synthetic tunnel checks, explicit invitation dismissal, separate handoff and distribution states | Two physical hosts. No external release performed |
| RC-14 | Repeated canvas checks at 650, 480 and 320 px, reduced motion and dark theme | VoiceOver and extended profiling |

This change does not introduce a CI callback or a distribution service. A release decision alone must never be shown as successful publication.
