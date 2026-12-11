# DuoBoard MVP Product Requirements

## Summary

DuoBoard is a lightweight, browser-based whiteboard for two people to sketch
and think together. A user creates a board and shares its link or code; the
other participant joins without creating an account. Drawing, presence, and
board updates are synchronized in real time.

This PRD describes the current MVP product scope. Deployment and production
hosting are not included.

## Problem

People often need to explain an idea visually while talking with one other
person. General-purpose collaboration suites can be too heavy for a quick
sketch, while sending screenshots or describing a diagram in text interrupts
the conversation.

## Target users

- **Board creator:** wants to start a shared sketch quickly and invite one
  person.
- **Guest participant:** wants to open the invite and contribute immediately,
  without an account or setup.

The MVP is optimized for casual, two-person collaboration rather than teams or
permanent workspaces.

## Goals and success criteria

1. A creator can make a board and share it using a link or board code.
2. Two participants can join the same board and see edits appear live.
3. Participants can sketch, make shapes, navigate the canvas, and undo or redo
   their own work.
4. A temporary network interruption does not discard a completed offline
   stroke; it is saved locally and retried after reconnecting.
5. A duplicated tab cannot silently take over the same participant session.
6. The experience is usable with a mouse, keyboard, touch, or supported pen
   input in a modern browser.

## Core user journey

1. The creator opens DuoBoard and selects **Create a new board**.
2. DuoBoard creates a board and opens its workspace.
3. The creator uses **Share board** to copy the invite link, or shares the board
   code.
4. The guest opens the link or enters the code on the landing page.
5. Both participants draw and see each other's edits and cursor activity.
6. If a participant briefly disconnects, they can continue drawing locally;
   completed strokes are queued and synced when the connection returns.

## Functional requirements

### Board creation and joining

- The landing page must provide board creation and joining by board code.
- A new board must receive a unique, unguessable board identifier.
- The creator must be able to copy a shareable board URL.
- Board codes must be validated before navigation; invalid codes should show
  an actionable error.
- A board supports at most two participant seats. An unavailable or full board
  must return a clear connection error.
- No account is required.

### Drawing and canvas

- Provide pencil, eraser, line, rectangle, and circle tools.
- Let participants select stroke color and width.
- Render committed board operations consistently for both participants.
- Provide undo and redo scoped to the current participant's operations.
- Clearing the board is a shared action and must be undoable by the participant
  who performed it.
- Provide canvas zoom and pan, plus a fit/reset view.
- Support keyboard shortcuts for tools, undo/redo, and zoom; avoid intercepting
  shortcuts while the user is typing in a form control.
- Show remote participant cursors while they are on the board.

### Realtime collaboration and recovery

- The server is authoritative for participant identity, board state, and
  operation ordering.
- Board changes and participant presence must be synchronized over a persistent
  realtime connection.
- On reconnect, the client must restore the server's board snapshot.
- After a successful join, completed strokes created while offline must be
  stored in a validated local outbox and replayed after reconnecting.
- The UI must indicate connection state, remote participant presence, queued
  offline strokes, and actionable errors.
- Do not silently discard invalid or unsynced local data.
- Prevent a duplicated browser tab from reusing a participant's active session.

## Non-functional requirements

- **Privacy:** no account data is collected. Board access is link/code based;
  anyone with a valid board link may attempt to join while a seat is available.
  Users should not treat an unlisted board as a secure private workspace.
- **Data integrity:** validate client messages and persisted local board data;
  enforce limits on room operations, points, and update rates.
- **Resilience:** keep board snapshots and participant token hashes in
  process-memory SQLite for the lifetime of the backend process.
- **Compatibility:** use modern browsers that support the APIs required for
  safe tab isolation. Web Locks are unavailable on insecure non-loopback HTTP
  origins, so plain-HTTP LAN access must not be presented as working unless
  HTTPS or a safe fallback is provided.
- **Local runtime:** the current local app uses React/Vite, Django Channels,
  Daphne, SQLite, and an in-memory Channels layer. The realtime coordination
  model is single-process.
- **Deployment:** production hosting, multi-process scaling, and public
  internet access are explicitly out of scope for this MVP.

## Out of scope

- Accounts, profiles, teams, and access-management roles.
- More than two simultaneous participants.
- Chat, audio/video, comments, and notifications.
- File/image uploads, templates, and board export.
- Long-term board library, search, or cross-device account sync.
- Production deployment, scaling, and operational dashboards.

## MVP acceptance checklist

- [ ] A user can create a board and reach its workspace.
- [ ] A second browser context can join using the share link or board code.
- [ ] Both participants see a completed stroke and remote cursor updates.
- [ ] A participant can disconnect, draw offline, reconnect, and sync the
      completed stroke without losing it.
- [ ] A duplicated tab is prevented from reusing the active participant seat.
- [ ] Connection failures, invalid codes, and full rooms are communicated in
      the UI.
- [ ] LAN sharing is only considered supported when the browser origin meets
      the secure-context requirement or a tested fallback is implemented.
