// How long a request waits on the phones. Claude Code cancels a hook at the hook's own timeout, so
// the hook (install-hooks.js) says in its address how long that is, /hook/permission?wait=<seconds>,
// and the bridge lets go a little before. A session keeps the hooks it started with: one whose hook
// is from before this has no `wait` in it and Claude Code's 600 seconds, and gets just under that.
//
// Twelve hours: an evening and a night. Claude Code names no maximum for a hook's timeout, and held
// requests were answered after hours without trouble (docs/05-phone.md, "How long a request waits",
// says how that was measured, and how long).

export const WAIT_S = 12 * 3600;
const OLD_WAIT_S = 600;          // Claude Code's default, and the hook's timeout before `wait`

// `wait` as it came in the address -> how long to hold the request, in ms. The margin is a sixtieth,
// a minute at most: 590 s of 600, 11 h 59 min of 12 h.
export function holdMs(wait, { unattended = false } = {}) {
  const s = /^\d{1,6}$/.test(String(wait ?? '')) && Number(wait) > 0 ? Math.min(Number(wait), WAIT_S) : OLD_WAIT_S;
  const capped = unattended ? Math.min(s, OLD_WAIT_S) : s;
  return Math.round((capped - Math.min(60, capped / 60)) * 1000);
}

export const waitPath = `/hook/permission?wait=${WAIT_S}`;
