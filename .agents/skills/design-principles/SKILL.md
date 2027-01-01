---
name: design-principles
description: Agent Space's principles for choosing between options. Use before you pick a design, default, scope cut or fix, when two goals conflict, and when you review a change against the project's direction.
---

# Design principles

The earlier principle wins. Name the one that decided when you report a choice. `AGENTS.md` holds the working rules. These cover what it does not.

1. **Lose nothing silently.** Every message, chat and worker ends in a state that someone is told about. A read never changes state. What the user deleted stays deleted.
2. **Stock T3 Code never gets worse.** A person who never starts a Swarm gets upstream's behavior. An upstream test that fails only on the fork is a bug in the fork.
3. **Ship only what passed.** Every push to `pm` is offered to every installed copy, so the checks run first, on that commit.
4. **A default needs a measured win.** An option can ship on judgment. It becomes the default when a comparison shows that it solves more, or the same for less.
5. **Stay close to upstream.** Fork code lives in fork folders. An edit to an upstream file is a few marked lines that call it.
6. **One source for each fact.** Code and docs link to a definition and never copy it. Removing a feature removes its docs, tables and settings too.

If a principle is wrong for the case, say so and ask before you break it.
