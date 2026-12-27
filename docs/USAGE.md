# How to use Agentic Platform

**English** · [Slovenčina](sk/USAGE.md)

## How it works in one minute

| What you see | What it really is |
|---|---|
| **The city** | your disk, the folders with your projects |
| **A building** | a group of projects (e.g. Work, School, Personal) |
| **A floor** | one project folder |
| **The floor lead** | Claude Code started in exactly that folder; it sees and changes only that project |
| **The team** | specialists (`.claude/agents/*.md`) the lead sends tasks to on its own |
| **A card** | you decide: in Ask mode the agent changes nothing without your click |

**One rule:** write a task on the floor of the project it is about. When you do not know which one, type it into "What needs doing?" in the city overview.

The city does nothing on its own. It works only when you give a lead a task, exactly like starting Claude Code in that folder.

## Your first 10 minutes

1. **Click the floor of a project you know.** Its office opens with the lead.
2. **First task, reading only:** "Look at this project and tell me in 5 points what is in it and what is unfinished." The agent reads without asking and answers about your project.
3. **Second task with a change:** something small, e.g. "Add to the README how to start the project." A card with the exact write appears. Read it and click Allow or Reject.
4. **Team:** write "Propose a team." A card with candidates appears; hire one.
5. **When you do not know where:** in the city overview type a task into "What needs doing?" and see where the city sends it.

The app has the same thing as lessons: on the first start it offers a quick tour, a detailed one or a live lesson in a practice folder. You find them later in **Settings › Learn**.

Keep the **Ask** mode at first so you see every step of the agent. When you trust it, switch to **Edits without asking**.

## I want to…

| I want to | Where and what to write |
|---|---|
| fix a bug or add a feature | on the project's floor: what fails, how to reproduce it, what you expect |
| see what the agent will do first | **Plan first** mode, then "go ahead with the plan" |
| click less | **Edits without asking** or **Auto** mode (the guards still apply) |
| do several things at once in different projects | **Dispatch** in the city overview: write all tasks at once |
| continue earlier work | key **W** (Workroom), the conversation list on the left |
| make the agent remember something | tell it; it proposes a rule or a note with a card |
| change the city itself (buildings, colors) | **Control center**: "change the city settings" |
| save my limit | a lower model or effort, a new conversation rather than a very long one |

Below is a detailed description of every part.

## The city

- **Rotate and zoom:** drag with the mouse, zoom with the wheel. Hovering over a floor shows its name and recent conversations.
- **Buildings** are your groups of projects, **floors** are single projects. A floor where an agent is working pulses gently. When an agent waits for your approval, the floor gets a strong band and "waiting for you" lights up in the top bar.
- **Brain** (if you have one) is the building in the middle, key **G**.
- **Archive:** projects without activity sit in a low annex next to the building. When you start working in one, it returns to the tower.

## Office and chat

1. **Click a floor** to open its office: the lead in the middle, team members around.
2. Tell the lead what you need. The agent works directly in the project folder, like Claude Code.
3. **Approvals:** in Ask mode the agent shows a card with the exact step before it writes or runs something. Allow / Reject. For fewer clicks, switch the mode next to the message field:
   - **Ask** (the default): a card before every change and command, except read-only ones and what your Claude Code settings allow,
   - **Edits without asking**: file changes and simple file commands (`mkdir`, `touch`) go through, other commands ask,
   - **Plan first**: the agent proposes a plan first and changes nothing,
   - **Auto**: the agent works on its own and asks only at risky steps, the guards still apply.
4. **Model and effort** are also next to the message field. Higher effort = more thorough, but it uses more of your limit.
5. **Enter** sends the message, **⌘↵** sends it right away, even while the agent is working. **@** adds a file of the project.
6. **Changes** in the conversation header shows the uncommitted changes of the project file by file, or only those of this conversation (the project must be in git). **Rewind here** under your message returns the files and the conversation to the state before it (files changed by a command in the terminal do not go back).
7. **▶ Run** at a command in the answer runs it in the project folder and shows the output under it. It starts only by your click.

![The office of the Databases floor: the team on the left, on the right the agent Notes with a "Write file" card and the Approve, Always and Reject buttons](images/floor-approval.png)

## Team

- Ask the lead to **"propose a team"**. It goes through the project and proposes team members with a card (name, role, what they do). You click Hire, Edit or No.
- Team members are plain files `.claude/agents/<name>.md` in the project; they also work in Claude Code itself.
- The lead sends them tasks on its own (delegation); you confirm model and effort with a card. You can also write to a team member directly (click them in the office).

## Memory and notes

- When a decision is made, the agent proposes a note with a card: a **rule** for the project's `CLAUDE.md` (how to work in the project) or a **note** for the Brain or the project folder. The proposed note is written only after your click. The nightly Chronicler, which tidies notes on its own, is off until you turn it on in the Brain (key **G**).

## When you do not know where a task belongs

- **"What needs doing?"** in the city overview: type the task, the city suggests a floor and an agent.
- **Dispatch:** write several tasks at once, the city splits them and suggests a team for each. Start them all at once or keep them for later.

## Workroom (W)

All conversations of the city on one screen without 3D: on the left the list (waiting for you, running, recent), in the middle the chat. Good for longer work.

![The Workroom: on the left the conversations waiting for you and running, in the middle the open conversation with an approval card, on the right a small map of the city](images/workroom.png)

## Control center

The floor of the app itself. Tell its agent what you want to change in the city (for example "add a building for clients", "change the color of Projects", "I want a darker background"). You see the changes in the Control center bar and start commit and push with a click. When the server changes, the agent restarts it after your approval.

## Settings (⌘,)

Appearance (Layers or Classic city, larger text, language), notifications (sound, quiet mode, quiet until), usage and saving level, floor management (rename, hide, move), scheduled tasks. To change buildings and notes, say "change the city settings" in the Control center or in the app folder.

## Saving your subscription limit

- Use effort `medium` for normal work, `high` for hard things.
- Give small tasks to a cheaper model (Sonnet, Haiku).
- Rather end a long conversation and start a new one. You see the estimated cost at every message and the limits in the top bar.

## Backups

The server keeps a copy of its state (conversations, messages, permissions, schedules) in `data/backups`, one for each of the last 7 days. Pictures, attachments and keys are not in it. A damaged file is replaced from the last good copy by itself.

To go back to a day, stop the server and run this in the app folder:

```bash
npm run restore                  # lists the backups
npm run restore -- 2026-01-31    # puts that day back
```

The state from before the restore stays in `data/backups/before-restore-…`, so you can return to it the same way.

## Keys

In the city: **G** Brain, **P** panel, **W** Workroom, **⌘K** search, **U** report a bug, **Esc** back, **?** shortcut line, **⌘,** Settings.
