# Pending-Task Action Monitor

## User and need

Developers running the workflow need to see which task should be handled next without manually checking `tasks.json`.

## Outcome

The monitor periodically checks `tasks.json` and displays the `action` of the first task whose status is `pending`.

## Requirements

- The monitor must run in Docker.
- It must check `tasks.json` immediately on startup, then every 5 seconds.
- “First” means the task's order in the JSON array.
- On each check, it must display the first pending task's `action` in the console.
- It must not execute the action or change the file.
- If no task is pending, it must display a clear “no pending tasks” message.
- If the file cannot be read or contains invalid task data, it must report the error clearly rather than display a misleading action.

## Acceptance criteria

1. With the current `tasks.json`, the first displayed action is `sync_database`.
2. Tasks whose status is not `pending` are skipped.
3. If multiple tasks are pending, only the first pending task's action is displayed per check.
4. The monitor checks again at 5-second intervals and reflects changes to `tasks.json` on a subsequent check.
5. If no tasks are pending, the console reports that state.
6. The monitor can be started and run in Docker with `tasks.json` available to it; startup and file/data errors are visible to the user.

## Assumptions

- The first check happens immediately at startup.
- The same pending action may be displayed on later checks until the file changes.
- The task format follows the structure in the current `tasks.json`.

## Out of scope

- Executing actions.
- Updating task statuses.
- Handling more than one pending task per check.

## Priority and measurement

This is the core workflow and is high priority. Success is measured by meeting the acceptance criteria, including selecting the first pending task correctly and checking at the specified interval.