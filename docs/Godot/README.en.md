# Godot 4 delivery for RelayComb Team · v1

[Chinese guide](README.md) · [Node templates](templates.en.json) · [Acceptance record](acceptance.md)

In New request → Development template, choose the second option, Godot 游戏开发. The first option keeps project defaults. Creation snapshots the 14 built-in Chinese templates for this request and uses local release handoff. Extra advisors, tool assignments, explicit file choices and execution settings remain in place. Check execution and cost notices before submitting. The header shows Godot. Subsequent requests and quick commands default to project settings.

The optional developmentTemplate field accepts godot or default. Unknown values fail. With no picks, game/project.godot alone selects game/scripts, otherwise scripts at the repository root. Each lane gets its own GDScript file. Attach scripts to scenes separately. English JSON is a reference. Run `python3 -IB docs/Godot/verify.py` for both template sets and see [checks](validation.md).

Freeze cases, cameras, budget and human approval before engineering. Confirm signals, resource ownership, saves and frame budgets. Separate logic from presentation. Assign one writer to shared files. The current source picker includes gd but misses tscn, tres and gdshader. The parallel planner excludes gd. Integrate unsupported files locally. Keep binary assets out of text patches. Track provenance, authorization, hashes, costs, pivots, collision and mesh budgets. Reuse instances before generating paid variants.

Pin the commit and matching Godot export templates. Import from scratch, export and inspect logs. Run deterministic gameplay and separate real-device visual checks. Collect independent reviews on the same candidate. Block on missing evidence or open P0/P1 findings. Recheck changed cases and interfaces after revisions.

For authorized macOS arm64 builds, Codex signs nested code then the app with Developer ID, hardened runtime and timestamp outside synced folders. Verify the extracted ZIP with strict codesign checks and rerun gameplay and save tests. Record SHA-256 and retain a compatible fallback. Signing does not imply notarization. Stop at local handoff without further authorization.
