# Changelog

> **手动或自动地给上下文剪枝——烧到30亿TOKEN时就认为非常必要的功能。**

## 0.1.0 — 2026-12-24

Initial public release.

- Added **折叠** and **隐藏** actions to every manageable user message and finalized assistant answer.
- Collapse hides a message from the transcript while keeping it in later model context.
- Hide removes a message from later model context through DSH's native surface replacement while preserving the raw Session log; visibility can be restored without re-entering context.
- Added a topic management panel: AI topic options, one main thread, branch topics, segment reassignment, new/rename/delete topic, and batch collapse/expand/hide/show.
- Added persistence, optimistic-safe client updates, sticky batch controls, confirmations for irreversible context changes, and per-message restore actions.
- Added the initial visual identity, cover, screenshots, icon rasters, and marketplace metadata.
