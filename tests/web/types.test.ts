import assert from "node:assert/strict";
import { test } from "node:test";
import { CREW } from "../../src/agents/lobby_agents.ts";
import {
  ALIASES,
  Role,
  APPROVALS as SERVER_APPROVALS,
  EFFORTS as SERVER_EFFORTS,
  TTLS,
} from "../../src/core/domain.ts";
import { INBOX_CHAT } from "../../src/mail/inbox.ts";
import { LABEL } from "../../src/mail/mailboxes.ts";
import { PENDING_HEAD as SERVER_PENDING_HEAD } from "../../src/memory/model.ts";
import { Gate } from "../../src/orchestrator/state.ts";
import { ROUTINES_CHAT } from "../../src/reports/routines.ts";
import { PENDING_HEAD } from "../../web/src/feed.ts";
import { colorFor, ROLE_COLOR } from "../../web/src/office/colors.ts";
import { GATE_ROLE } from "../../web/src/office/director.ts";
import {
  APPROVALS,
  CACHES,
  EFFORTS,
  hiddenTabs,
  INBOX,
  MAILBOX_NAMES,
  MODELS,
  OPENS,
  ROLES,
  ROUTINES,
  CREW as WEB_CREW,
} from "../../web/src/types.ts";

test("test_an_admin_loses_no_tab_the_status_body_decides", () => {
  assert.deepEqual(hiddenTabs(true, true), []);
});

test("test_a_non_admin_has_no_account_or_models_tab", () => {
  assert.deepEqual(hiddenTabs(false, true), ["account", "models"]);
});

test("test_a_server_without_routines_hides_the_routines_tab", () => {
  assert.deepEqual(hiddenTabs(true, false), ["routines"]);
  assert.deepEqual(hiddenTabs(false, false), ["account", "models", "routines"]);
});

// What the page copies from the server by hand: nothing else would notice a drift.
test("test_the_values_the_page_copies_from_the_server_match_the_servers", () => {
  assert.deepEqual([...ROLES].sort(), Object.values(Role).sort());
  assert.deepEqual(MODELS.map((m) => [m.alias, m.id]).sort(), Object.entries(ALIASES).sort());
  assert.deepEqual(EFFORTS, ["auto", ...SERVER_EFFORTS]);
  assert.deepEqual(CACHES, ["default", ...TTLS]);
  assert.deepEqual(
    APPROVALS.map((a) => a.mode),
    [...SERVER_APPROVALS],
  );
  assert.equal(INBOX, INBOX_CHAT);
  assert.equal(ROUTINES, ROUTINES_CHAT);
  assert.deepEqual(MAILBOX_NAMES, LABEL);
  assert.deepEqual(
    [...WEB_CREW],
    CREW.map((c) => c.name),
  );
  assert.equal(PENDING_HEAD, SERVER_PENDING_HEAD);
  // the office's gate → desk table: one entry per gate, each a role
  assert.deepEqual(Object.keys(GATE_ROLE).sort(), Object.values(Gate).sort());
  for (const role of Object.values(GATE_ROLE)) assert.ok(ROLES.includes(role as Role), role);
});

/** The hue (degrees) of a `#rrggbb` or `hsl(h, …)` colour. */
function hue(color: string): number {
  const hsl = /^hsl\((\d+),/.exec(color);
  if (hsl) return Number(hsl[1]);
  const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(color.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return Math.round((h * 60 + 360) % 360);
}
const GOLD = [35, 56]; // the human's colour (the tech-lead keeps it, until the owner decides)
const VIOLET = [250, 310];
const within = (h: number, [from, to]: number[]) => h >= from && h < to;

test("test_no_agent_role_but_the_tech_lead_wears_gold_and_none_wears_violet", () => {
  for (const [role, color] of Object.entries(ROLE_COLOR)) {
    const h = hue(color);
    assert.equal(within(h, VIOLET), false, `${role} is violet`);
    assert.equal(within(h, GOLD), role === "tech-lead", `${role} hue ${h}`);
  }
  // and the roles tell apart: no two within 20 degrees
  const hues = Object.entries(ROLE_COLOR)
    .map(([role, c]) => [role, hue(c)] as const)
    .sort((a, b) => a[1] - b[1]);
  for (let i = 1; i < hues.length; i++)
    assert.ok(hues[i][1] - hues[i - 1][1] >= 20, `${hues[i - 1][0]} and ${hues[i][0]}`);
});

test("test_a_custom_agent_never_gets_a_gold_violet_or_status_hue", () => {
  // gold and violet, and the bands of the status marks: red `[-]`, green `[+]`
  const BANDS = [GOLD, VIOLET, [0, 20], [90, 160], [340, 360]];
  for (let i = 0; i < 3000; i++) {
    const h = hue(colorFor(`agent-${i}`));
    assert.equal(
      BANDS.some((b) => within(h, b)),
      false,
      `agent-${i} hue ${h}`,
    );
  }
});

test("test_steer_is_a_command_that_is_sent_and_never_opens_the_scorecard_while_retro_does", () => {
  assert.equal(Object.hasOwn(OPENS, "/steer"), false); // `/steer <text>` steers the running turn
  assert.equal(OPENS["/retro"], "scorecard");
});
