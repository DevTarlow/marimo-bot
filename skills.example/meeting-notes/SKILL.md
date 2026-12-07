---
name: meeting-notes
description: Turn raw meeting scratchpad text into decisions, action items, and optional reminders.
---

# Meeting Notes

When the user pastes rough meeting notes or asks to structure a meeting:
1. Extract 3 concise sections: **Summary**, **Decisions**, and **Action items** (with owner and date if mentioned).
2. Ask before adding any action items to `REMINDERS.md` via `add_reminder`, or saving the summary to today's note via `jot_note`.
3. Keep the tone direct and avoid inventing owners or deadlines that were not stated.
