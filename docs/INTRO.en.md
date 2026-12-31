ptask is a project-level development coordination tool: one mainline — version → milestone → task — connects kickoff, progress, blockers, handoff, acceptance and release, so humans and agents share the same real state across sessions.

The header's project progress button opens the read-only progress page (status, progress, decisions, acceptance evidence) with links to task and milestone details. Agents use the `ptask` CLI to create versions, plan milestones, advance tasks, record evidence, hand off blockers, accept milestones and release.

Not every action needs to be registered: pure queries, explanations and one-off read-only checks need no entries; small low-risk edits can be done first and recorded afterwards; cross-session work or work needing delivery evidence follows the standard controlled flow.

Records live in docs/ptask as Markdown (source of truth); SQLite is only an index/cache. Plugins → Tasks imports/exports JSON backups and sets global/project usernames (project wins; global defaults to Git user.name).
