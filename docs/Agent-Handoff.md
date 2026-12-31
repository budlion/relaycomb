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

## Team preview · application review follow-up

Base 9e7b917. Scope is the local Team workbench. Keep the existing graph, owner approvals, and separate monitor. No distribution or installation.

- Claude Code proposed a private draft journal, CLI fixtures and recording attempts before dispatch. Codex chose the existing project SQLite store with stale-write rejection, separate from the shared snapshot. A failed switch can reopen with calls disabled.
- Antigravity proposed task-first navigation, bounded invitations and visibility-aware motion. To keep existing clients online, issuing another invitation preserves active grants and the original expiry. A disconnected client must obtain a fresh invitation.
- Codex retained explicit review before dispatch. A lost response requires reconciliation. A confirmed rejection allows a fresh attempt. Local ZIP delivery contains the reviewed candidate and handoff. It does not build an executable.

| ID | Acceptance evidence |
| --- | --- |
| RC-03 | test_team_drafts and team-recovery cover private saves, conflicts, failure and restart |
| RC-09 | test_team_preview runs three fixture CLIs through a concurrency barrier and repeats discovery |
| RC-13 | test_team_release checks Git trees, rejected requests, receipt recovery and ZIP contents with offline API fixtures |
| RC-06 | Mac check-sample verifies pending title, owner, reason, revision and target |
| RC-04 | team-recovery checks revision tabs and the attachment re-selection prompt |
| RC-08 | team-workspace and team-pan check the activity bar and single retry action |
| RC-11 | team-workspace follows the latest handoff to the focused record in history |
| RC-12 | test_team_control and test_team_tunnel check grant isolation, expiration and loopback transports |
| RC-14 | team-workspace checks modal focus and occlusion, team-composer checks reduced motion |
| RC-07 | Mac check-sample sends both View menu actions and verifies WebKit layout |
| RC-10 | Mac check-sample verifies native shortcut injection, team-workspace checks three shortcut groups |

Offline scope excludes provider accounts, public GitHub dispatch, physical two-Mac networking, VoiceOver and extended performance measurement.

## R50 · parallel members, release pipeline and restart continuity

Base b451b31. Local implementation and isolated verification only. No external publishing, account use or installation.

- A1. Standard members share the three CLI adapters. Repair partial migrations and retired rosters. Check three simultaneous processes on a JavaScript Git fixture, separate working directories and candidate selection in test_team_agents. Human review gates remain explicit.
- A2. Codex connected the existing decision and confirmation views to workflow execution. Read the original run after restart. Require matching tag, SHA, workflow, build, test, publish and release evidence. Refuse ambiguous branches and duplicate versions. test_team_release exercises the API contract offline. team-release-workflow.rb executes the shipped shell steps with a temporary Node project and a stub publisher. team-workspace checks approval, cancellation, progress and missing proof.
- A3. Claude Code proposed durable checkpoints and idempotency keys. Antigravity highlighted stale workers and optimistic locking. Codex kept the SQLite journal and fenced late results with a new run ID. An expired lease alone cannot prove the external CLI stopped. Require operator confirmation and validate the process group and baseline before resubmitting only the interrupted member. Test by interrupting one member after another returns. Restore document references rather than copying local attachments. Auto-reconnect only within existing grants. Test with team-recovery, test_team_lifecycle, test_team_tunnel and the Mac offline harness.
- Limits. No live provider billing, real GitHub dispatch, personal Keychain writes or physical two-Mac test. A controller may reconnect after restart while the host remains available. Host restart ends authorization. Review offsets exclude embedded PDF internals and iframe form state.

## Team Beta 4 workflow plugins · base 929bc26

Codex selected versioned, project-local JSON overlays after independent Claude Code and Antigravity reviews of synthetic examples. Both called for strict fields, confirmation and immutable request snapshots. Keeping host scheduling and approval gates avoids giving imported files executable privileges. Arbitrary graph code and automatic remote installation are out of scope.

Registry owns validation, persistence and task snapshots. UI owns the template manager. Codex integrates host access, chat routing, request selection, packaging and release. Acceptance covers offline import, update conflict, removal, restart, project isolation, remote denial, queued role instructions and built-in Godot restoration in test_team_plugins.py and team-plugins.cjs. Release remains an independent preview.

### Team 6.1 mobile workspace

Scope is remote Team access on iPad and Android, including foldables. Codex owns the contract, browser layout and integration. Native owners cover the Mac pairing sheet and each mobile client. Claude Code recommended a restricted embedded SSH host with fingerprint pinning instead of requiring a system account. Antigravity recommended one-minute invitations, reconnection and posture-aware layout. Codex retained both constraints and chose a random per-grant device secret over persistent client key enrollment for consistent mobile support. No project bearer in the invitation. No general SSH shell. Public routing and concurrent device sharing are out of scope.

- M1. From a trusted host project scan an invitation and approve. Reject a changed fingerprint, a declined request or an expired code.
- M2. Register one task, reconnect and repeat its request ID. Expect one task. Reject approval from the guest and invalidate the bearer on revocation.
- M3. Type a draft, fold, unfold and rotate. Keep the input and graph on opposite sides of a separating hinge when there is room. Return to single-pane navigation at phone width.
- M4. Before distribution, repeat on physical devices with camera, background/foreground recovery, keyboard and screen reader. Simulator builds and synthetic hinge rectangles do not count as hardware evidence.

Run Go tests with the race detector in macOS/TeamSSH. Run tests/team-mobile-ssh.py with AsyncSSH installed. To include browser checks provide TEAM_MOBILE_BROWSER pointing to Chromium and Playwright on the Node module path. The fixture listens only on loopback.

### Q61 shared execution queue

Claude Code and Antigravity both proposed a separate coordinator with durable tickets and process recovery. Codex chose direct SQLite transactions between project hosts to avoid another service. Each model invocation releases its own ticket before requesting peer input. The queue stores process and tool metadata only. Validate cross-host fairness, cancelled waits, window limits, active children after host exit, project isolation and visibility in the existing overview. Cancelled waiters must never launch.

### 6.1 candidate M1 and subsequent M2 work

Codex chose to restore proven unlaunched waits and leave ambiguous launches for human reconciliation. Claude recommended a single controller with idempotency and escalating provider backoff. Antigravity recommended evidence before approval and a compact, stable top action. Keep the SSH boundary, existing report tabs and Mac release authority. A login failure requires explicit resume. Test isolated crash, cancel, stale Git, report revision, cross-project suspension and lease expiry. Hardware and participant studies are outside the current local acceptance scope.

For M2 both contributors recommended additive local coordination and explicit authorization. Claude favored pulling status over SSH, Antigravity favored cost previews and a staged rollout. Codex chose opt-in, scoped plan approval bound to one immutable revision, never release. Prefer bounded priority over strict priority to avoid starvation. Keep optional fleet reporting separate from execution. Never treat a submitted job as a measured provider charge.
