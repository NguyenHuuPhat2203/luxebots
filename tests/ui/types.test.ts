import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { CREW } from "../../src/agents/lobby_agents.ts";
import {
  ALIASES,
  CACHE_TTLS,
  Role,
  APPROVALS as SERVER_APPROVALS,
  EFFORTS as SERVER_EFFORTS,
} from "../../src/core/domain.ts";
import { INBOX_CHAT } from "../../src/mail/inbox.ts";
import { MAILBOX_LABEL } from "../../src/mail/mailboxes.ts";
import { PENDING_HEAD as SERVER_PENDING_HEAD } from "../../src/memory/model.ts";
import { Gate } from "../../src/orchestrator/state.ts";
import { ROUTINES_CHAT } from "../../src/reports/routines.ts";
import { PENDING_HEAD } from "../../ui/src/feed.ts";
import { colorOf, faceFileOf, ROLE_COLOR } from "../../ui/src/office/colors.ts";
import { GATE_ROLE } from "../../ui/src/office/director.ts";
import {
  APPROVALS,
  CACHES,
  EFFORT_PICKS,
  hiddenTabs,
  INBOX,
  MAILBOX_NAMES,
  OPENS,
  ROLES,
  ROUTINES,
  ALIASES as WEB_ALIASES,
  CREW_NAMES as WEB_CREW,
} from "../../ui/src/types.ts";

test("test_the_tabs_a_user_may_not_see_follow_from_admin_and_routines", () => {
  assert.deepEqual(hiddenTabs(true, true), []);
  assert.deepEqual(hiddenTabs(false, true), ["account", "models"]);
  assert.deepEqual(hiddenTabs(true, false), ["routines"]);
  assert.deepEqual(hiddenTabs(false, false), ["account", "models", "routines"]);
});

test("test_the_values_the_page_copies_from_the_server_match_the_servers", () => {
  assert.deepEqual([...ROLES].sort(), Object.values(Role).sort());
  assert.deepEqual(WEB_ALIASES, [...ALIASES]);
  assert.deepEqual(EFFORT_PICKS, ["auto", ...SERVER_EFFORTS]);
  assert.deepEqual(CACHES, ["default", ...CACHE_TTLS]);
  assert.deepEqual(APPROVALS.map((a) => a.mode).sort(), [...SERVER_APPROVALS].sort());
  assert.equal(INBOX, INBOX_CHAT);
  assert.equal(ROUTINES, ROUTINES_CHAT);
  assert.deepEqual(MAILBOX_NAMES, MAILBOX_LABEL);
  assert.deepEqual(
    [...WEB_CREW],
    CREW.map((c) => c.name),
  );
  assert.equal(PENDING_HEAD, SERVER_PENDING_HEAD);
  assert.deepEqual(Object.keys(GATE_ROLE).sort(), Object.values(Gate).sort());
  for (const role of Object.values(GATE_ROLE)) assert.ok(ROLES.includes(role as Role), role);
});

type Channels = { red: number; green: number; blue: number; max: number; chroma: number };

function sextantOf({ red, green, blue, max, chroma }: Channels): number {
  if (max === red) return ((green - blue) / chroma) % 6;
  if (max === green) return (blue - red) / chroma + 2;
  return (red - green) / chroma + 4;
}

function hue(color: string): number {
  const hsl = /^hsl\((\d+),/.exec(color);
  if (hsl) return Number(hsl[1]);
  const [red, green, blue] = [1, 3, 5].map((i) => Number.parseInt(color.slice(i, i + 2), 16) / 255);
  const max = Math.max(red, green, blue);
  const chroma = max - Math.min(red, green, blue);
  return Math.round((sextantOf({ red, green, blue, max, chroma }) * 60 + 360) % 360);
}
const GOLD = [35, 56];
const VIOLET = [250, 310];
const within = (degrees: number, [from, end]: number[]): boolean =>
  degrees >= from && degrees < end;

test("test_no_agent_role_or_custom_agent_wears_gold_violet_or_a_status_hue", () => {
  (function noAgentRoleButTheTechLeadWearsGoldAndNoneWearsViolet(): void {
    for (const [role, color] of Object.entries(ROLE_COLOR)) {
      const degrees = hue(color);
      assert.equal(within(degrees, VIOLET), false, `${role} is violet`);
      assert.equal(within(degrees, GOLD), role === "tech-lead", `${role} hue ${degrees}`);
    }
    const hues = Object.entries(ROLE_COLOR)
      .map(([role, c]) => [role, hue(c)] as const)
      .sort((a, b) => a[1] - b[1]);
    for (let i = 1; i < hues.length; i++)
      assert.ok(hues[i][1] - hues[i - 1][1] >= 20, `${hues[i - 1][0]} and ${hues[i][0]}`);
  })();
  (function aCustomAgentNeverGetsAGoldVioletOrStatusHue(): void {
    const STATUS_RED_AND_GREEN = [
      [0, 20],
      [90, 160],
      [340, 360],
    ];
    const BANDS = [GOLD, VIOLET, ...STATUS_RED_AND_GREEN];
    for (let i = 0; i < 3000; i++) {
      const degrees = hue(colorOf(`agent-${i}`));
      assert.equal(
        BANDS.some((b) => within(degrees, b)),
        false,
        `agent-${i} hue ${degrees}`,
      );
    }
  })();
});

test("test_every_role_has_a_picture_of_its_own_and_every_custom_agent_one_of_a_hair_style", () => {
  const custom = Array.from({ length: 300 }, (_, i) => faceFileOf(`agent-${i}`));
  assert.deepEqual([...new Set(custom)].sort(), ["bun", "curly", "long", "short"]);
  assert.deepEqual(Object.keys(ROLE_COLOR).map(faceFileOf), Object.keys(ROLE_COLOR));
  for (const name of [...Object.keys(ROLE_COLOR), ...new Set(custom)]) {
    const file = new URL(`../../ui/public/assets/faces/${name}.svg`, import.meta.url);
    assert.match(readFileSync(file, "utf-8"), /<g id="face"/, name);
  }
});

test("test_the_bare_slash_commands_open_their_ui_and_a_steer_never_does", () => {
  assert.equal(Object.hasOwn(OPENS, "/steer"), false);
  assert.equal(OPENS["/retro"], "scorecard");
  assert.deepEqual(
    [
      "/status",
      "/login",
      "/settings",
      "/telegram",
      "/discord",
      "/inbox",
      "/routine",
      "/stats",
      "/retro",
      "/search",
      "/memory",
    ].map((command) => OPENS[command]),
    [
      "account",
      "account",
      "models",
      "connections",
      "connections",
      "connections",
      "routines",
      "scorecard",
      "scorecard",
      "search",
      "memory",
    ],
  );
  for (const command of [
    "/logout",
    "/clear",
    "/new",
    "/compact",
    "/learn",
    "/flow",
    "/approve",
    "/reject",
    "/delete",
    "/agents",
  ])
    assert.equal(Object.hasOwn(OPENS, command), false);
});
