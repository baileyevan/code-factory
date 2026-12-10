---
description: Open the Code Factory dashboard, a local page showing which step each factory run is at and whether it looks stuck.
argument-hint: [--port N] [--stop]
---

# Code Factory: dashboard

Arguments: $ARGUMENTS

- If the arguments contain `--stop`, run this from the project root:
  `node "${CLAUDE_PLUGIN_ROOT}/scripts/dashboard.js" --stop`
- Otherwise run:
  `node "${CLAUDE_PLUGIN_ROOT}/scripts/dashboard.js" --detach --force-open $ARGUMENTS`

The script starts the dashboard in the background (or reuses the one already running for this project), opens it in the browser and prints its URL. Tell the user the URL in one line.

If `node` is not found, tell the user the dashboard needs Node.js 18 or newer (https://nodejs.org). If the script fails for another reason, show its error message.

The page only listens on 127.0.0.1 and is read-only. It shuts down by itself after an hour with no open tab.
