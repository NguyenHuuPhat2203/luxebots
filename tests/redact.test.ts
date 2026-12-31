import assert from "node:assert/strict";
import { test } from "node:test";
import {
  holdsCredential,
  isValidIban,
  passesLuhn,
  type RedactContext,
  Redactor,
  redact,
  redactTokens,
} from "../src/std/redact.ts";

const repeated = (count: number, unit: string = "a"): string => unit.repeat(count);
const withLuhn = (prefix: string): string => {
  for (let digit = 0; digit < 10; digit++)
    if (passesLuhn(`${prefix}${digit}`)) return `${prefix}${digit}`;
  throw new Error("no check digit");
};
const same = (text: string, context: RedactContext = {}): string => redact(text, context).text;

type Row = [what: string, text: string, want: string];

function table(rows: readonly Row[], context: RedactContext = {}): void {
  for (const [what, text, want] of rows) assert.equal(same(text, context), want, what);
}

test("test_credentials_keys_and_headers_are_replaced_and_the_words_around_them_stay", () => {
  table([
    ["anthropic", `key sk-ant-api03-${repeated(30, "Ab1")} end`, "key [credential-1] end"],
    ["openai project key", `sk-proj-${repeated(30, "x9")}`, "[credential-1]"],
    ["openai key", `OPENAI=sk-${repeated(40, "q7")}`, "OPENAI=[credential-1]"],
    ["github classic", `ghp_${repeated(36, "A1")}`, "[credential-1]"],
    [
      "github oauth, user, server, refresh",
      `gho_${repeated(36)} ghu_${repeated(36)} ghs_${repeated(36)} ghr_${repeated(36)}`,
      "[credential-1] [credential-2] [credential-3] [credential-4]",
    ],
    ["github fine-grained", `github_pat_11${repeated(30, "B2")}`, "[credential-1]"],
    ["gitlab", `glpat-${repeated(20, "z")}`, "[credential-1]"],
    ["slack bot token", `xoxb-1234567890-${repeated(12, "k")}`, "[credential-1]"],
    ["slack user token", `xoxp-1234567890-${repeated(12, "k")}`, "[credential-1]"],
    [
      "slack webhook",
      "post to https://hooks.slack.com/services/T000/B000/XXXXXXXXXXXX now",
      "post to [credential-1] now",
    ],
    [
      "discord bot",
      `Bot M${repeated(23, "Q")}.${repeated(6, "w")}.${repeated(27, "e")}`,
      "Bot [credential-1]",
    ],
    ["telegram bot", `123456789:${repeated(35, "T")}`, "[credential-1]"],
    ["google api key", `AIza${repeated(35, "G")}`, "[credential-1]"],
    ["google oauth access token", `ya29.${repeated(40, "o")}`, "[credential-1]"],
    ["google client secret", `GOCSPX-${repeated(28, "S")}`, "[credential-1]"],
    [
      "aws access key id",
      "AKIAIOSFODNN7EXAMPLE and ASIAIOSFODNN7EXAMPLE",
      "[credential-1] and [credential-2]",
    ],
    [
      "aws secret access key",
      "aws_secret_access_key = wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
      "aws_secret_access_key = [credential-1]",
    ],
    [
      "stripe",
      `sk_live_${repeated(24, "s1")} rk_live_${repeated(24, "r2")}`,
      "[credential-1] [credential-2]",
    ],
    [
      "jwt",
      "t=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVPmB92K27uhbU",
      "t=[credential-1]",
    ],
    ["luxebots personal key", `hc_${repeated(43, "k9")}`, "[credential-1]"],
  ]);
  const pem =
    "-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\nxyz/+abc==\n-----END RSA PRIVATE KEY-----";
  assert.equal(same(`before\n${pem}\nafter`), "before\n[credential-1]\nafter");
  assert.equal(same(`-----BEGIN PRIVATE KEY-----\nMIIE\nabc`), "[credential-1]");
  assert.equal(
    same("-----BEGIN PUBLIC KEY-----\nMIIE\n-----END PUBLIC KEY-----").includes("MIIE"),
    true,
  );
  table([
    ["bearer", "Authorization: Bearer abcdefgh12345678", "Authorization: Bearer [credential-1]"],
    [
      "basic in curl",
      `-H "Authorization: Basic dXNlcjpwYXNzd29yZA=="`,
      `-H "Authorization: Basic [credential-1]"`,
    ],
    [
      "json header",
      `{"Authorization":"Bearer abcdefgh12345678"}`,
      `{"Authorization":"[credential-1]"}`,
    ],
    [
      "prose",
      "Basic configuration-management practices",
      "Basic configuration-management practices",
    ],
  ]);
});

test("test_a_value_whose_key_names_a_secret_goes_and_one_that_only_looks_like_it_stays", () => {
  table([
    ["env", "GITHUB_TOKEN=abcd1234efgh", "GITHUB_TOKEN=[credential-1]"],
    ["shell with quotes", `export DB_PASSWORD="hunter2 x"`, `export DB_PASSWORD="[credential-1]"`],
    ["json", `{"api_key": "abc123xyz", "n": 1}`, `{"api_key": "[credential-1]", "n": 1}`],
    [
      "json escaped inside a string",
      String.raw`{\"password\": \"hunter2\"}`,
      String.raw`{\"password\": \"[credential-1]\"}`,
    ],
    ["yaml", "client_secret: s3cr3t!\nname: x", "client_secret: [credential-1]\nname: x"],
    ["camel case", `accessToken: "tok_123456"`, `accessToken: "[credential-1]"`],
    [
      "query string",
      "https://x.io/cb?token=abc123&state=1",
      "https://x.io/cb?token=[credential-1]&state=1",
    ],
    ["flag", "run --password=letmein --verbose", "run --password=[credential-1] --verbose"],
    ["spaces around the sign", "passwd = hunter2", "passwd = [credential-1]"],
    [
      "a short number is a password when the key says password",
      "password=1234",
      "password=[credential-1]",
    ],
    ["private key name", "private_key: abcdef", "private_key: [credential-1]"],
  ]);
  for (const text of [
    "author: Jane",
    "max_tokens: 4096",
    "token_count: 55",
    "token: string",
    "password: null",
    "auth: required",
    "password: opts.password,",
    "token: getToken(),",
    "auth-service:8080",
    `password: \${DB_PASSWORD}`,
    "secret: <your secret>",
    "api_key: $KEY",
    "pwd: [credential-9]",
  ]) {
    assert.equal(same(text), text, text);
  }
});

test("test_urls_and_emails_are_cleaned", () => {
  table([
    [
      "user and password",
      "https://bob:pa55@git.corp.io/x.git",
      "https://[credential-1]@git.corp.io/x.git",
    ],
    [
      "database",
      "postgres://admin:s3cret@db.internal.corp:5432/app",
      "postgres://[credential-1]@db.internal.corp:5432/app",
    ],
    [
      "token as the user",
      `https://${repeated(24, "t1")}@github.com/o/r`,
      "https://[credential-1]@github.com/o/r",
    ],
    ["ssh git user", "ssh://git@github.com/org/repo.git", "ssh://git@github.com/org/repo.git"],
    ["scp style remote", "git@github.com:org/repo.git", "git@github.com:org/repo.git"],
  ]);
  const result = redact("clone https://user:pw@host.com/x?e=a@b.co ok");
  assert.equal(result.text, "clone https://[credential-1]@host.com/x?e=[email-1] ok");
  assert.deepEqual(result.counts, { credential: 1, email: 1 });
  assert.equal(same("password=jane@corp.io"), "password=[credential-1]");
  table([
    ["plain", "mail jane.doe+x@gmail.com.", "mail [email-1]."],
    ["upper case", "JANE@Corp.IO", "[email-1]"],
    ["in angle brackets", "From: Jane <jane@corp.io>", "From: Jane <[email-1]>"],
  ]);
  for (const keep of [
    "a@example.com",
    "b@sub.example.org",
    "c@example.net",
    "logo@2x.png",
    "pkg@1.2.3",
    "@types/node",
    "lodash@latest",
    "me@localhost",
  ]) {
    assert.equal(same(keep), keep, keep);
  }
});

test("test_phone_numbers_go_and_other_numbers_stay", () => {
  table([
    ["e164 with spaces", "call +84 912 345 678 now", "call [phone-1] now"],
    ["e164 compact", "+84912345678", "[phone-1]"],
    ["e164 dashes", "+1-415-555-2671", "[phone-1]"],
    ["uk", "+44 20 7946 0958", "[phone-1]"],
    ["vietnamese, spaces", "sđt 0912 345 678 nhé", "sđt [phone-1] nhé"],
    ["vietnamese, compact", "0912345678", "[phone-1]"],
    ["vietnamese, dots", "091.234.5678", "[phone-1]"],
    ["vietnamese, dashes", "0912-345-678", "[phone-1]"],
    ["us, brackets", "(415) 555-2671", "[phone-1]"],
    ["us, dashes", "415-555-2671", "[phone-1]"],
  ]);
  assert.equal(same("+84 912 345 678 then +84912345678"), "[phone-1] then [phone-1]");
  for (const keep of [
    "0412345678",
    "1733400000000",
    "a0912345678b",
    "2026-12-05",
    "12:30:45",
    "1,234,567",
    "1048576 bytes",
    "x+12345678",
    "src/a.ts:120:45",
    "v1.2.3.4",
    "100.50",
  ]) {
    assert.equal(same(keep), keep, keep);
  }
});

test("test_cards_and_ibans_go_only_when_their_checks_pass", () => {
  table([
    ["visa with spaces", "card 4111 1111 1111 1111 ok", "card [card-1] ok"],
    ["visa with dashes", "4111-1111-1111-1111", "[card-1]"],
    ["mastercard", "5555555555554444", "[card-1]"],
    ["amex", "378282246310005", "[card-1]"],
    ["amex grouped 4-6-5", "3782 822463 10005", "[card-1]"],
    ["19 digits", withLuhn("621234567890123456"), "[card-1]"],
    ["luhn fails", "4111 1111 1111 1112", "4111 1111 1111 1112"],
    ["luhn fails, pure digits", "4111111111111112", "4111111111111112"],
    ["twelve digits", "411111111111", "411111111111"],
    ["a card inside a longer digit run", "41111111111111111111", "41111111111111111111"],
    ["a digit prefix does not hide the card", "order 12 4111 1111 1111 1111", "order 12 [card-1]"],
    ["inside a hash", "ab4111111111111111cd", "ab4111111111111111cd"],
  ]);
  assert.equal(passesLuhn("4111111111111111"), true);
  assert.equal(passesLuhn("4111111111111112"), false);
  const digits = "9999999999999995";
  assert.equal(passesLuhn(digits), true);
  assert.equal(same(digits), digits);
  assert.equal(same("1234 5678 9012 3452"), "[card-1]");
  table([
    ["gb with spaces", "pay GB82 WEST 1234 5698 7654 32 today", "pay [iban-1] today"],
    ["gb compact", "GB82WEST12345698765432", "[iban-1]"],
    ["de", "DE89 3704 0044 0532 0130 00", "[iban-1]"],
    ["fr", "FR7630006000011234567890189", "[iban-1]"],
    ["wrong check digits", "GB82 WEST 1234 5698 7654 33", "GB82 WEST 1234 5698 7654 33"],
    ["too short", "GB82 WEST", "GB82 WEST"],
    ["words after it are not eaten", "GB82 WEST 1234 5698 7654 32 AND more", "[iban-1] AND more"],
  ]);
  assert.equal(isValidIban("GB82WEST12345698765432"), true);
  assert.equal(isValidIban("GB82WEST12345698765433"), false);
  for (const bad of [
    "",
    "GB82",
    "gb82west12345698765432",
    "GB82WEST1234569876543",
    `GB82${"W".repeat(31)}`,
  ]) {
    assert.equal(isValidIban(bad), false, bad);
  }
});

test("test_ip_mac_and_national_ids_go_only_in_their_forms", () => {
  table([
    ["public v4", "from 8.8.8.8 and 203.0.113.7", "from [ip-1] and [ip-2]"],
    ["with a port", "http://8.8.8.8:8080/x", "http://[ip-1]:8080/x"],
    ["172.32 is public", "172.32.0.1 172.15.0.1", "[ip-1] [ip-2]"],
    ["public v6", "2001:db8::1 and 2606:4700:4700::1111", "[ip-1] and [ip-2]"],
    ["full v6", "2001:0db8:85a3:0000:0000:8a2e:0370:7334", "[ip-1]"],
    ["eight groups, no ::", "2001:1:2:3:4:5:6:7", "[ip-1]"],
    ["last of 2000::/3", "3fff::1", "[ip-1]"],
  ]);
  for (const keep of [
    "127.0.0.1",
    "127.1.2.3",
    "10.1.2.3",
    "172.16.5.5",
    "172.31.255.255",
    "192.168.1.10",
    "0.0.0.0",
    "169.254.1.1",
    "http://127.0.0.1:3000/x",
    "::1",
    "fe80::1",
    "fd00::1",
    "2001:db8:::1",
    "2001:zz::1",
    "2001:1:2:3:4:5:6:7::8",
    "2001:1:2:3:4:5:6",
    "4001::1",
    "12:30:45",
    "std::vector",
    "a::b",
    "1.2.3",
    "01.02.03.04",
  ]) {
    assert.equal(same(keep), keep, keep);
  }
  table([
    ["colons", "eth 00:1A:2B:3C:4D:5E up", "eth [mac-1] up"],
    ["dashes", "00-1a-2b-3c-4d-5e", "[mac-1]"],
  ]);
  assert.equal(same("00:1A:2B:3C:4D:5E and 00-1a-2b-3c-4d-5e"), "[mac-1] and [mac-1]");
  for (const keep of ["00:1a:2b:3c:4d", "aa:bb:cc:dd:ee:ff:00:11", "00:1a-2b:3c-4d:5e"]) {
    assert.equal(same(keep), keep, keep);
  }
  table([
    ["cccd", "CCCD: 079123456789", "CCCD: [id-1]"],
    ["cmnd", "CMND 123456789", "CMND [id-1]"],
    ["can cuoc", "Căn cước công dân số 079123456789.", "Căn cước công dân số [id-1]."],
    ["chung minh", "chứng minh nhân dân: 123456789", "chứng minh nhân dân: [id-1]"],
    ["ssn with dashes", "SSN 123-45-6789", "SSN [id-1]"],
    ["social security", "Social Security Number is 123456789", "Social Security Number is [id-1]"],
    ["no space", "cccd079123456789", "cccd[id-1]"],
  ]);
  for (const keep of [
    "079123456789",
    "id 123456789012",
    "commit 123456789",
    "order 123-45-6789",
    "CCCD 1234567890123",
    "SSN none",
  ]) {
    assert.equal(same(keep), keep, keep);
  }
});

test("test_home_folders_and_the_machines_identities_go", () => {
  table([
    ["windows", String.raw`C:\Users\phat\proj\a.ts`, String.raw`~\proj\a.ts`],
    ["windows json-escaped", String.raw`C:\\Users\\phat\\x`, String.raw`~\\x`],
    ["windows slashes", "D:/Users/phat/x", "~/x"],
    ["linux", "/home/phat/work/a.ts", "~/work/a.ts"],
    ["mac", "open /Users/phat/Desktop", "open ~/Desktop"],
    ["wsl", "/mnt/c/Users/phat/x", "~/x"],
    ["shared windows folder", String.raw`C:\Users\Public\Docs`, String.raw`C:\Users\Public\Docs`],
    ["a path of the project", "src/home/page.ts", "src/home/page.ts"],
  ]);
  const context = {
    identities: ["Phat Nguyen", "phatng", "me@corp.io", "ab", "  "],
    host: "WORKSTATION-7",
  };
  table(
    [
      ["name and host", "Hi phat nguyen from workstation-7", "Hi [name-1] from [host-1]"],
      ["the same name again", "PHAT NGUYEN, phatng", "[name-1], [name-2]"],
      ["inside a word", "emphatngic", "emphatngic"],
      ["a login in a sentence", "pushed by phatng's branch", "pushed by [name-1]'s branch"],
      ["an identity that is an email is an email", "mail me@corp.io", "mail [email-1]"],
      ["too short to be one", "ab and cd", "ab and cd"],
      ["a vietnamese sentence around a name", "Cảm ơn phatng nhé", "Cảm ơn [name-1] nhé"],
    ],
    context,
  );
  assert.equal(same("it runs on localhost", { host: "localhost" }), "it runs on localhost");
});

test("test_the_secrets_of_the_store_are_found_in_every_encoding_and_a_value_is_one_placeholder", () => {
  const value = 'p@ss/w0rd+1234"x';
  const b64 = Buffer.from(value).toString("base64");
  const context = {
    secrets: { "github.token": value, "slack.bot:T1": "abcdEFGH12345678", short: "1234567" },
  };
  table(
    [
      ["raw", `use ${value} here`, "use [secret:github.token] here"],
      ["url encoded", `?k=${encodeURIComponent(value)}&x=1`, "?k=[secret:github.token]&x=1"],
      ["json escaped", `{"v":${JSON.stringify(value)}}`, `{"v":"[secret:github.token]"}`],
      ["base64", `data ${b64} end`, "data [secret:github.token] end"],
      [
        "base64 without padding",
        `data ${b64.replace(/=+$/, "")} end`,
        "data [secret:github.token] end",
      ],
      ["a scoped name", "x abcdEFGH12345678 y", "x [secret:slack.bot:T1] y"],
      ["under 8 characters is left alone", "key 1234567", "key 1234567"],
      [
        "the store wins over the key name",
        "password=abcdEFGH12345678",
        "password=[secret:slack.bot:T1]",
      ],
    ],
    context,
  );
  const aligned = same(
    `Authorization: Basic ${Buffer.from(`me:${value}`).toString("base64")}`,
    context,
  );
  assert.equal(aligned, "Authorization: Basic bWU6[secret:github.token]");
  const shifted = same(
    `Authorization: Basic ${Buffer.from(`bob:${value}`).toString("base64")}`,
    context,
  );
  assert.equal(shifted, "Authorization: Basic [credential-1]");
  const redactor = new Redactor({ identities: ["Jane Roe"] });
  assert.equal(redactor.redact("a@x.io and b@x.io"), "[email-1] and [email-2]");
  assert.equal(
    redactor.redact("later B@x.io, a@x.io, +84 912 345 678"),
    "later [email-2], [email-1], [phone-1]",
  );
  assert.equal(redactor.redact("and jane roe, then c@x.io"), "and [name-1], then [email-3]");
  assert.deepEqual(redactor.counts, { email: 5, phone: 1, name: 1 });
  assert.equal(redactor.redact("nothing here"), "nothing here");
});

test("test_what_is_not_secret_stays_and_redacting_is_idempotent_and_linear", () => {
  for (const keep of [
    "3f786850e387550fdab836ed7e6dc881de23001b",
    "3f78685",
    "a3b1c9d8e7f60123456789abcdef0123456789abcdef0123456789abcdef0123",
    "123e4567-e89b-12d3-a456-426614174000",
    "1.2.3",
    "v10.0.19045",
    "^4.17.21",
    "1.2.3-beta.4",
    "2026-12-05T10:30:15.123Z",
    "localhost:8080",
    "http://localhost:8765/api/log?channel=web:ab12",
    "src/a.ts:120:45",
    "0x7ffee4b3c8a0",
    "Xin chào, đây là một câu tiếng Việt: không có gì ở đây.",
    "const x = 4111;",
  ]) {
    assert.equal(same(keep), keep, keep);
  }
  const result = redact("Liên hệ: Nguyễn Văn A, email an@x.vn, sđt 0912 345 678 — cảm ơn ạ! ✓");
  assert.equal(result.text, "Liên hệ: Nguyễn Văn A, email [email-1], sđt [phone-1] — cảm ơn ạ! ✓");
  assert.deepEqual(result.counts, { email: 1, phone: 1 });
  const text =
    "mail a@x.io, call +84 912 345 678, card 4111 1111 1111 1111, password=hunter2, /home/phat/x";
  const once = same(text);
  assert.equal(same(once), once);
  const clean = "nothing to see";
  assert.equal(redact(clean).text, clean);
  assert.equal(redact("").text, "");
  const started = performance.now();
  for (const text of [
    "1 ".repeat(40_000),
    "a".repeat(200_000),
    "-".repeat(100_000),
    "1-".repeat(60_000),
    "A1".repeat(60_000),
    "password:".repeat(10_000),
    `-----BEGIN PRIVATE KEY-----${"x".repeat(100_000)}`,
    "http://".repeat(20_000),
    "a@".repeat(30_000),
    "0".repeat(100_000),
    ":".repeat(50_000),
  ]) {
    redact(text, { identities: ["someone"], secrets: { n: "abcdefghij" } });
  }
  assert.ok(performance.now() - started < 8000, "scanning stayed fast");
});

test("test_text_that_is_published_loses_every_credential_and_stored_value_the_export_finds", () => {
  const secrets = { "mcp.env:db": JSON.stringify({ PGPASSWORD: "correct-horse-battery" }) };
  const published = redactTokens(
    "postgres://ann:hunter2secret@db/app password=Sw0rdfish! sk-proj-abcdefghij0123456789ABCDEFGH correct-horse-battery",
    secrets,
  );
  assert.equal(published, "postgres://[redacted]@db/app password=[redacted] [redacted] [redacted]");
});

test("test_the_strings_inside_a_stored_json_secret_are_redacted_one_by_one", () => {
  const secrets = {
    "mcp.headers:search": JSON.stringify({ Authorization: "Bearer plainwordtoken" }),
    "gmail.oauth": JSON.stringify({ tokens: { refresh_token: "opaque.refresh.value" } }),
  };
  assert.equal(
    redact("sent plainwordtoken then opaque.refresh.value", { secrets }).text,
    "sent [secret:mcp.headers:search] then [secret:gmail.oauth]",
  );
});

test("test_redacting_published_text_stays_fast_on_long_runs_of_one_character", () => {
  const secrets = { "mcp.env:db": JSON.stringify({ DB_PASSWORD: `${repeated(12, "a")}1` }) };
  const runs: readonly (readonly [string, string])[] = [
    ["", " "],
    ["authorization:", " "],
    ["authorization", " "],
    ["password", " "],
    ["", "="],
    ["", ":"],
    ["", "a"],
    ["", "<"],
    ["", "@"],
    ["", "/"],
    ["https://", "a"],
  ];
  for (const [start, unit] of runs) {
    const text = start + repeated(200_000, unit);
    const started = performance.now();
    redactTokens(text, secrets);
    holdsCredential(text, secrets);
    assert.ok(performance.now() - started < 1000, JSON.stringify([start, unit]));
  }
  assert.equal(
    redactTokens("Authorization:   Bearer   abcdefgh12345678"),
    "Authorization:   Bearer   [redacted]",
  );
});

test("test_only_the_secret_strings_inside_a_stored_json_secret_are_redacted", () => {
  const stored = {
    NODE_ENV: "production",
    KIND: "database",
    Accept: "application/json",
    ENDPOINT: "https://db.internal.example/api2",
    CONFIG: "/etc/luxebots2/config.json",
    MODEL: "claude-sonnet-5-6",
    AUTH_MODE: "disabled",
    BLOB: "q7Rk2mZp9Xw4Ld81",
    "X-Api-Key": "plainwordsonly",
    PROXY: "Bearer anotherplainword",
  };
  const secrets = { "mcp.env:db": JSON.stringify(stored) };
  const ordinary =
    "send application/json to the production database at https://db.internal.example/api2 " +
    "with /etc/luxebots2/config.json and claude-sonnet-5-6, disabled";
  assert.equal(redactTokens(ordinary, secrets), ordinary);
  assert.equal(
    redactTokens("q7Rk2mZp9Xw4Ld81 plainwordsonly anotherplainword", secrets),
    "[redacted] [redacted] [redacted]",
  );
  assert.equal(redactTokens(JSON.stringify(stored), secrets), "[redacted]");
});

test("test_published_prose_loses_an_assignment_only_when_its_value_looks_like_a_secret", () => {
  for (const prose of [
    "fix auth: redirect loop after login",
    "password: reset link expires",
    "token limit=2000000 is kept",
    "the secret: keep it short!",
  ]) {
    assert.equal(redactTokens(prose), prose, prose);
  }
  assert.equal(
    redactTokens("password=hunter2hunter2 postgres://user:pass@host"),
    "password=[redacted] postgres://[redacted]@host",
  );
  assert.equal(
    redactTokens('password="open sesame" secret=ab#cdefg password=12345678'),
    'password="[redacted]" secret=[redacted] password=[redacted]',
  );
});
