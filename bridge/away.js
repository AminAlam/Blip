// Away mode: you're away from the Mac, and nobody will answer Claude for a while.
//
// While it's on, the bridge answers each approval, question and plan Claude Code asks for at once
// (the PermissionRequest HTTP hook, /hook/permission) with a "no" and a note that says why and
// what to do instead, so a session carries on with what it can do without you rather than wait.
// And when a session ends its turn, the Stop hook (/hook/stop, install-hooks.js) asks it, once a
// turn, to keep going with anything else it can do toward what you asked.
//
// The Stop hook's note is fixed in ~/.claude/settings.json: the bridge only says "away" or nothing,
// so whatever answers on its port can make a session go on once a turn, never tell it what to do.
// Claude Code passes stop_hook_active once a Stop hook has kept the turn going; the bridge doesn't
// ask twice (and Claude Code caps it too).

const NOTES = {
  tool: 'The user is away from the computer, so nobody can approve this right now. Do not wait for them: '
    + 'carry on with any other work toward what they asked that does not need this, and leave this step for when they are back. '
    + 'At the end, say what is waiting for their approval.',
  question: 'The user is away from the computer and cannot answer right now. If one answer is clearly safe and easy to change later, '
    + 'go with it and say which one you chose. Otherwise carry on with whatever you can do without the answer, and ask again when they are back.',
  plan: 'The user is away from the computer and cannot review this plan right now. Do not start on it. '
    + 'Keep the plan as it is, do any read-only research that would make it better, and present it again when they are back.',
};

export const kindOf = (tool) => (tool === 'ExitPlanMode' ? 'plan' : tool === 'AskUserQuestion' ? 'question' : 'tool');

// The PermissionRequest hook's answer while away
export function awayAnswer(tool) {
  return { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'deny', message: NOTES[kindOf(tool)] } } };
}

// Should this Stop keep the turn going? Only the main thread's, and only once a turn.
export const nudge = (ev) => ev?.hook_event_name === 'Stop' && !ev.stop_hook_active && !ev.agent_id;
