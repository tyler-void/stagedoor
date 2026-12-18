import { expect, test } from "bun:test";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { flattenErrors } from "../src/api.ts";
import { parsePermissions } from "../src/commands.ts";
import { findCommand, main, parseArgs } from "../src/cli.ts";
import { FLAGS, intentStates, withIntent } from "../src/flags.ts";
import { sniffImage } from "../src/image.ts";
import { readDotenv } from "../src/token.ts";

const TOKEN = "MTIzNDU2Nzg5MDEyMzQ1Njc4.fake.token-value-0000";
const APP_ID = "123456789012345678";

/** A fake Discord: an app, a bot user, commands and emojis in memory; records every request. */
function fakeDiscord(over: { flags?: number; failNext?: { status: number; body: unknown } } = {}) {
  const state = {
    app: { id: APP_ID, name: "daily-drip", description: "", tags: [] as string[], flags: over.flags ?? FLAGS.APPLICATION_COMMAND_BADGE!, bot_public: false, approximate_guild_count: 1 },
    commands: [{ id: "c1", application_id: APP_ID, version: "v", name: "shop", description: "Show today's shop", type: 1 }],
    emojis: [{ id: "e1", name: "vp", animated: false }],
    server: undefined as ReturnType<typeof serverState> | undefined,
  };
  const requests: { method: string; path: string; body: any; auth: string }[] = [];
  let failNext = over.failNext;
  const fetch = async (url: string, init: RequestInit) => {
    const path = url.replace("https://discord.com/api/v10", "");
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    requests.push({ method: String(init.method), path, body, auth: String((init.headers as Record<string, string>).Authorization) });
    if (failNext) {
      const f = failNext;
      failNext = undefined;
      return Response.json(f.body, { status: f.status, headers: f.status === 429 ? { "retry-after": "0" } : {} });
    }
    const m = `${init.method} ${path}`;
    if (m === "GET /applications/@me") return Response.json(state.app);
    if (m === "PATCH /applications/@me") {
      if (body.flags !== undefined) state.app.flags = (state.app.flags & ~(FLAGS.GATEWAY_PRESENCE_LIMITED! | FLAGS.GATEWAY_GUILD_MEMBERS_LIMITED! | FLAGS.GATEWAY_MESSAGE_CONTENT_LIMITED!)) | body.flags;
      Object.assign(state.app, { ...body, flags: state.app.flags });
      return Response.json(state.app);
    }
    if (m === "GET /users/@me") return Response.json({ id: APP_ID, username: "daily-drip", avatar: "abc", banner: null });
    if (m === `GET /applications/${APP_ID}/commands`) return Response.json(state.commands);
    if (m === `PUT /applications/${APP_ID}/commands`) {
      state.commands = body.map((c: any, i: number) => ({ ...c, id: `n${i}`, application_id: APP_ID, version: "v2" }));
      return Response.json(state.commands);
    }
    if (m.startsWith(`DELETE /applications/${APP_ID}/commands/`)) return new Response(null, { status: 204 });
    if (m === `GET /applications/${APP_ID}/emojis`) return Response.json({ items: state.emojis });
    if (m === `POST /applications/${APP_ID}/emojis`) return Response.json({ id: "e2", name: body.name, animated: false });
    if (m.startsWith(`DELETE /applications/${APP_ID}/emojis/`)) return new Response(null, { status: 204 });
    const server = serverRoute(state, m, body);
    if (server) return server;
    return Response.json({ message: "Unknown route", code: 0 }, { status: 404 });
  };
  return { state, requests, fetch };
}

const GUILD_ID = "900000000000000001";
const OWNER = "100000000000000001";
const FRIEND = "100000000000000002";
const BOSS = "100000000000000003"; // a role above the bot's: Discord refuses to rename them
const GAMERS = "300000000000000001";
const MODS = "300000000000000002";
const BOT_ROLE = "300000000000000003";

/** One server: owner, a friend, someone the bot can't touch, and the bot; a category with two channels. */
function serverState() {
  return {
    guild: { id: GUILD_ID, name: "the lads", owner_id: OWNER, approximate_member_count: 4 },
    members: [
      { user: { id: OWNER, username: "tyler" }, nick: null as string | null, roles: [] as string[], joined_at: "2024-01-01T00:00:00Z" },
      { user: { id: FRIEND, username: "sam", global_name: "Sammy" }, nick: "sam the man" as string | null, roles: [GAMERS], joined_at: "2024-01-01T00:00:00Z" },
      { user: { id: BOSS, username: "alex" }, nick: null as string | null, roles: [MODS], joined_at: "2024-01-01T00:00:00Z" },
      { user: { id: APP_ID, username: "daily-drip", bot: true }, nick: null as string | null, roles: [BOT_ROLE], joined_at: "2024-01-01T00:00:00Z" },
    ],
    roles: [
      { id: GUILD_ID, name: "@everyone", color: 0, permissions: "3072", position: 0, hoist: false, mentionable: false, managed: false },
      { id: GAMERS, name: "Gamers", color: 0, permissions: "0", position: 1, hoist: false, mentionable: false, managed: false },
      { id: MODS, name: "Mods", color: 0xff0000, permissions: "8198", position: 2, hoist: true, mentionable: false, managed: false },
      { id: BOT_ROLE, name: "daily-drip", color: 0, permissions: "8", position: 3, hoist: false, mentionable: false, managed: true },
    ],
    // What search finds: sam wrote 2 days ago, alex 100 days ago, tyler never.
    lastMessage: { [FRIEND]: { days: 2, count: 50 }, [BOSS]: { days: 100, count: 3 } } as Record<string, { days: number; count: number }>,
    channels: [
      { id: "200000000000000001", name: "Text Channels", type: 4, parent_id: null as string | null, position: 0 },
      { id: "200000000000000002", name: "general", type: 0, parent_id: "200000000000000001" as string | null, position: 0 },
      { id: "200000000000000003", name: "memes", type: 0, parent_id: "200000000000000001" as string | null, position: 1 },
    ],
  };
}

function serverRoute(state: { server?: ReturnType<typeof serverState> }, m: string, body: any): Response | null {
  const s = (state.server ??= serverState());
  if (m === "GET /users/@me/guilds?limit=200") return Response.json([{ id: GUILD_ID, name: s.guild.name, owner: false }]);
  if (m === `GET /guilds/${GUILD_ID}?with_counts=true`) return Response.json(s.guild);
  if (m === `GET /guilds/${GUILD_ID}/members?limit=1000&after=0`) return Response.json(s.members);
  if (m === `GET /guilds/${GUILD_ID}/channels`) return Response.json(s.channels);
  const nick = m.match(/^PATCH \/guilds\/\d+\/members\/(\d+|@me)$/);
  if (nick) {
    const id = nick[1] === "@me" ? APP_ID : nick[1];
    if (id === BOSS || id === OWNER) return Response.json({ message: "Missing Permissions", code: 50013 }, { status: 403 });
    const member = s.members.find((x) => x.user.id === id)!;
    if ("nick" in body) member.nick = body.nick;
    if (body.roles) member.roles = body.roles;
    return Response.json(member);
  }
  if (m === `GET /guilds/${GUILD_ID}/roles`) return Response.json(s.roles);
  if (m === `POST /guilds/${GUILD_ID}/roles`) {
    const r = { id: `30000000000000010${s.roles.length}`, color: 0, permissions: "0", position: 1, hoist: false, mentionable: false, managed: false, ...body };
    s.roles.push(r);
    return Response.json(r);
  }
  if (m === `PATCH /guilds/${GUILD_ID}/roles`) {
    for (const e of body) s.roles.find((r) => r.id === e.id)!.position = e.position;
    return Response.json(s.roles);
  }
  const role = m.match(/^(PATCH|DELETE) \/guilds\/\d+\/roles\/(\d+)$/);
  if (role) {
    const r = s.roles.find((x) => x.id === role[2])!;
    if (role[1] === "DELETE") {
      s.roles = s.roles.filter((x) => x !== r);
      return new Response(null, { status: 204 });
    }
    Object.assign(r, body);
    return Response.json(r);
  }
  const grant = m.match(/^(PUT|DELETE) \/guilds\/\d+\/members\/(\d+)\/roles\/(\d+)$/);
  if (grant) {
    if (grant[3] === MODS) return Response.json({ message: "Missing Permissions", code: 50013 }, { status: 403 });
    const member = s.members.find((x) => x.user.id === grant[2])!;
    member.roles = grant[1] === "PUT" ? [...member.roles, grant[3]!] : member.roles.filter((r) => r !== grant[3]);
    return new Response(null, { status: 204 });
  }
  const search = m.match(/^GET \/guilds\/\d+\/messages\/search\?author_id=(\d+)&/);
  if (search) {
    const found = s.lastMessage[search[1]!];
    return Response.json({
      doing_deep_historical_index: false,
      total_results: found?.count ?? 0,
      messages: found ? [[{ timestamp: new Date(Date.now() - found.days * 86_400_000).toISOString() }]] : [],
    });
  }
  if (m === `POST /guilds/${GUILD_ID}/channels`) {
    const c = { id: `20000000000000010${s.channels.length}`, parent_id: null, position: 0, ...body };
    s.channels.push(c);
    return Response.json(c);
  }
  if (m === `PATCH /guilds/${GUILD_ID}/channels`) {
    if (body.filter((e: any) => "parent_id" in e).length > 1) return Response.json({ message: "Only one channel can have a parent_id modified at a time", code: 40009 }, { status: 400 });
    for (const e of body) Object.assign(s.channels.find((c) => c.id === e.id)!, e);
    return new Response(null, { status: 204 });
  }
  const rename = m.match(/^PATCH \/channels\/(\d+)$/);
  if (rename) {
    const c = s.channels.find((x) => x.id === rename[1])!;
    c.name = body.name;
    return Response.json(c);
  }
  return null;
}

async function run(argv: string[], d = fakeDiscord(), env: Record<string, string> = { DISCORD_BOT_TOKEN: TOKEN }) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(argv, { out: (s) => out.push(s), err: (s) => err.push(s), env, fetch: d.fetch });
  return { code, out: out.join("\n"), err: err.join("\n"), d };
}

test("app: shows the app, with intents decoded; the token goes in a Bot header and never in the output", async () => {
  const r = await run(["app"], fakeDiscord({ flags: FLAGS.GATEWAY_PRESENCE_LIMITED! }));
  expect(r.code).toBe(0);
  expect(r.out).toContain("daily-drip (123456789012345678)");
  expect(r.out).toContain("presence on · members off · message-content off");
  expect(r.d.requests[0]?.auth).toBe(`Bot ${TOKEN}`);
  expect(r.out + r.err).not.toContain(TOKEN);
});

test("--json: {ok, data} on success, {ok:false, error} on failure, with Discord's code and field errors", async () => {
  const ok = await run(["intents", "--json"]);
  expect(JSON.parse(ok.out)).toEqual({ ok: true, data: { presence: "off", members: "off", "message-content": "off" } });
  const bad = await run(["app", "set", "--description", "x", "--json"], fakeDiscord({ failNext: { status: 400, body: { code: 50035, message: "Invalid Form Body", errors: { description: { _errors: [{ message: "Too long" }] } } } } }));
  expect(bad.code).toBe(2);
  expect(JSON.parse(bad.out)).toMatchObject({ ok: false, error: { status: 400, code: 50035, details: ["description: Too long"] } });
});

test("intents on/off sends only the settable bits and reports the result", async () => {
  const r = await run(["intents", "on", "presence", "message-content"]);
  expect(r.code).toBe(0);
  const patch = r.d.requests.find((q) => q.method === "PATCH");
  expect(patch?.body).toEqual({ flags: FLAGS.GATEWAY_PRESENCE_LIMITED! | FLAGS.GATEWAY_MESSAGE_CONTENT_LIMITED! });
  expect(r.out).toContain("presence: on");
  const off = await run(["intents", "off", "presence"], r.d);
  expect(off.d.requests.at(-1)?.body).toEqual({ flags: FLAGS.GATEWAY_MESSAGE_CONTENT_LIMITED! });
  expect((await run(["intents", "on", "typing"])).code).toBe(1);
});

test("--dry-run shows the request and sends nothing that changes anything", async () => {
  const r = await run(["app", "set", "--description", "Daily shop", "--tags", "valorant,shop", "--dry-run"]);
  expect(r.code).toBe(0);
  expect(r.d.requests.every((q) => q.method === "GET")).toBe(true);
  expect(r.out).toContain('[dry run] PATCH /applications/@me {"description":"Daily shop","tags":["valorant","shop"]}');
});

test("destructive commands need --yes (exit 3); --dry-run doesn't", async () => {
  const refused = await run(["commands", "clear", "--json"]);
  expect(refused.code).toBe(3);
  expect(JSON.parse(refused.out).error.needsYes).toBe(true);
  expect(refused.d.requests).toHaveLength(0);
  expect((await run(["commands", "clear", "--dry-run"])).code).toBe(0);
  const done = await run(["commands", "clear", "--yes"]);
  expect(done.d.requests.at(-1)).toMatchObject({ method: "PUT", path: `/applications/${APP_ID}/commands`, body: [] });
});

test("commands export strips Discord's own fields; import writes them back with a bulk overwrite", async () => {
  const exp = await run(["commands", "export", "--json"]);
  expect(JSON.parse(exp.out).data).toEqual([{ name: "shop", description: "Show today's shop", type: 1 }]);
  const dir = await mkdtemp(join(tmpdir(), "stagedoor-"));
  const file = join(dir, "commands.json");
  await writeFile(file, JSON.stringify([{ id: "old", name: "shop", description: "x", type: 1 }, { name: "preview", description: "y", type: 1 }]));
  const imp = await run(["commands", "import", file, "--yes"]);
  expect(imp.code).toBe(0);
  expect(imp.d.requests.at(-1)?.body).toEqual([{ name: "shop", description: "x", type: 1 }, { name: "preview", description: "y", type: 1 }]);
  expect(imp.out).toContain("/shop, /preview");
});

test("commands delete finds the command by name; an unknown one is a usage error", async () => {
  const r = await run(["commands", "delete", "/shop", "--yes"]);
  expect(r.d.requests.at(-1)).toMatchObject({ method: "DELETE", path: `/applications/${APP_ID}/commands/c1` });
  expect((await run(["commands", "delete", "nope", "--yes"])).code).toBe(1);
});

test("emojis: list, upload with the size limit, delete by name", async () => {
  expect((await run(["emojis"])).out).toBe("<:vp:e1>");
  const dir = await mkdtemp(join(tmpdir(), "stagedoor-"));
  const png = join(dir, "vp.png");
  await writeFile(png, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]));
  const up = await run(["emojis", "upload", "vp2", png]);
  expect(up.d.requests.at(-1)?.body).toMatchObject({ name: "vp2", image: expect.stringMatching(/^data:image\/png;base64,/) });
  const big = join(dir, "big.png");
  await writeFile(big, Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(300 * 1024)]));
  const tooBig = await run(["emojis", "upload", "big", big]);
  expect(tooBig.code).toBe(2);
  expect(tooBig.err).toContain("limit is 256 KiB");
  const del = await run(["emojis", "delete", "vp", "--yes"]);
  expect(del.d.requests.at(-1)).toMatchObject({ method: "DELETE", path: `/applications/${APP_ID}/emojis/e1` });
});

test("invite builds the authorize link with permissions by name or number, or a user-install link", async () => {
  expect((await run(["invite", "--permissions", "ViewChannel,SendMessages,EmbedLinks", "--guild", "999"])).out).toBe(
    `https://discord.com/oauth2/authorize?client_id=${APP_ID}&scope=bot%20applications.commands&permissions=19456&guild_id=999`,
  );
  expect((await run(["invite", "--user-install"])).out).toBe(`https://discord.com/oauth2/authorize?client_id=${APP_ID}&integration_type=1&scope=applications.commands`);
  expect(parsePermissions("8")).toBe(8n);
  expect(parsePermissions("SendMessagesInThreads")).toBe(1n << 38n);
});

test("usage errors: unknown command or option, missing token (exit 1)", async () => {
  expect((await run(["frobnicate"])).code).toBe(1);
  const opt = await run(["app", "--colour", "red"]);
  expect(opt.code).toBe(1);
  expect(opt.err).toContain("--colour");
  const noToken = await run(["app"], fakeDiscord(), {});
  expect(noToken.code).toBe(1);
  expect(noToken.err).toContain("DISCORD_BOT_TOKEN");
});

test("the token can come from an env file; a rate limit is waited out and retried", async () => {
  const dir = await mkdtemp(join(tmpdir(), "stagedoor-"));
  const env = join(dir, ".env");
  await writeFile(env, `# bot\nDISCORD_TOKEN="${TOKEN}"\n`);
  const r = await run(["bot", "--env-file", env], fakeDiscord({ failNext: { status: 429, body: { retry_after: 0, message: "slow down" } } }), {});
  expect(r.code).toBe(0);
  expect(r.d.requests).toHaveLength(2);
  expect(r.d.requests[1]?.auth).toBe(`Bot ${TOKEN}`);
});

test("describe lists every command with its options, for agents; help works per command", async () => {
  const d = JSON.parse((await run(["describe"])).out);
  expect(d.commands.map((c: any) => c.command)).toContain("intents on");
  expect(d.commands.find((c: any) => c.command === "commands clear")).toMatchObject({ mutating: true, destructive: true });
  expect(d.exitCodes[3]).toContain("--yes");
  expect((await run(["help", "app", "set"])).out).toContain("--tags <value>");
});

test("helpers: args, command lookup, flags, images, dotenv, nested errors", () => {
  expect(parseArgs(["app", "set", "--description=a b", "--json", "--tags", "x,y"], new Set(["json"]))).toEqual({ words: ["app", "set"], options: { description: "a b", json: true, tags: "x,y" } });
  expect(findCommand(["intents", "on", "presence"])?.args).toEqual(["presence"]);
  expect(findCommand(["intents"])?.command.path).toEqual(["intents"]);
  expect(intentStates(FLAGS.GATEWAY_MESSAGE_CONTENT!)).toMatchObject({ "message-content": "on (verified app)" });
  expect(withIntent(FLAGS.APPLICATION_COMMAND_BADGE! | FLAGS.GATEWAY_PRESENCE_LIMITED!, "members", true)).toBe(FLAGS.GATEWAY_PRESENCE_LIMITED! | FLAGS.GATEWAY_GUILD_MEMBERS_LIMITED!);
  expect(sniffImage(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
  expect(sniffImage(new Uint8Array([1, 2, 3, 4]))).toBeNull();
  expect(readDotenv("export A=1\nB='two'\n# C=3\n")).toEqual({ A: "1", B: "two" });
  expect(flattenErrors({ tags: { "0": { _errors: [{ message: "Too long" }] } } })).toEqual(["tags.0: Too long"]);
});

test("server nick-all: renames everyone it may, skips the owner, bots and higher roles, and the backup undoes it", async () => {
  const d = fakeDiscord();
  expect((await run(["server", "nick-all", "oke"], d)).code).toBe(3); // overwrites: needs --yes
  expect(d.requests.filter((q) => q.method !== "GET")).toHaveLength(0);

  const dir = await mkdtemp(join(tmpdir(), "stagedoor-"));
  const backup = join(dir, "nicks.json");
  const r = await run(["server", "nick-all", "oke", "--yes", "--backup", backup, "--json"], d);
  expect(r.code).toBe(0);
  const data = JSON.parse(r.out).data;
  expect(data.changed).toEqual(["sam"]);
  expect(data.skipped.map((s: any) => s.target)).toEqual(["tyler", "alex"]);
  expect(data.skipped[0].reason).toContain("owner");
  expect(d.requests.some((q) => q.path === `/guilds/${GUILD_ID}/members/${OWNER}` && q.method === "PATCH")).toBe(false);
  expect(d.state.server!.members.map((m) => m.nick)).toEqual([null, "oke", null, null]);

  const saved = JSON.parse(await Bun.file(backup).text());
  expect(saved.guild.id).toBe(GUILD_ID);
  expect(saved.members.find((m: any) => m.id === FRIEND).nick).toBe("sam the man");
  // The backup names its server, so the undo needs no --guild.
  const undo = await run(["server", "import", backup, "--yes"], d);
  expect(undo.code).toBe(0);
  expect(undo.out).toContain("sam: oke → sam the man");
  expect(d.state.server!.members[1]!.nick).toBe("sam the man");
});

test("server nick: finds a member by display name; --except and --dry-run leave people alone", async () => {
  const d = fakeDiscord();
  const one = await run(["server", "nick", "Sammy", "oke"], d);
  expect(one.out).toBe("Set sam's nickname: sam the man → oke");
  expect(d.requests.at(-1)).toMatchObject({ method: "PATCH", path: `/guilds/${GUILD_ID}/members/${FRIEND}`, body: { nick: "oke" } });
  expect((await run(["server", "nick", "tyler", "oke"], d)).code).toBe(1); // the owner: Discord would refuse
  const dry = await run(["server", "nick-all", "none", "--except", "alex", "--dry-run"], d);
  expect(dry.out).toContain("Would rename 1 member to no nickname: sam");
  expect(dry.out).toContain(`[dry run] PATCH /guilds/${GUILD_ID}/members/${FRIEND} {"nick":null}`);
  expect(d.state.server!.members[1]!.nick).toBe("oke");
});

test("server channels: the sidebar tree; create into a category; move", async () => {
  const d = fakeDiscord();
  expect((await run(["server", "channels"], d)).out).toBe(
    ["TEXT CHANNELS  (200000000000000001, category, position 0)", "  # general  (200000000000000002, text, position 0)", "  # memes  (200000000000000003, text, position 1)"].join("\n"),
  );
  await run(["server", "channel", "create", "vc", "--type", "voice", "--category", "text channels"], d);
  expect(d.requests.at(-1)).toMatchObject({ method: "POST", body: { name: "vc", type: 2, parent_id: "200000000000000001" } });
  await run(["server", "channel", "move", "#memes", "--category", "none", "--position", "5"], d);
  expect(d.requests.at(-1)).toMatchObject({ method: "PATCH", path: `/guilds/${GUILD_ID}/channels`, body: [{ id: "200000000000000003", parent_id: null, position: 5 }] });
  expect((await run(["server", "channel", "create", "x", "--type", "closet"], d)).code).toBe(1);
});

test("server import: an edited export creates categories first, moves one channel per request, reorders and renames", async () => {
  const d = fakeDiscord();
  const exp = JSON.parse((await run(["server", "export", "--json", "--no-members"], d)).out).data;
  exp.channels.push({ name: "oke zone", type: "category" });
  const memes = exp.channels.find((c: any) => c.name === "memes");
  Object.assign(memes, { name: "oke", parent: "oke zone", parent_id: undefined, position: 0 });
  delete memes.parent_id;
  const general = exp.channels.find((c: any) => c.name === "general");
  Object.assign(general, { name: "oke", parent_id: null, position: 3 });
  const dir = await mkdtemp(join(tmpdir(), "stagedoor-"));
  const file = join(dir, "layout.json");
  await writeFile(file, JSON.stringify(exp));

  const r = await run(["server", "import", file, "--yes"], d);
  expect(r.code).toBe(0);
  const changes = d.requests.filter((q) => q.method !== "GET").map((q) => `${q.method} ${q.path}`);
  expect(changes).toEqual([`POST /guilds/${GUILD_ID}/channels`, `PATCH /guilds/${GUILD_ID}/channels`, `PATCH /guilds/${GUILD_ID}/channels`, "PATCH /channels/200000000000000002", "PATCH /channels/200000000000000003"]);
  const zone = d.state.server!.channels.find((c) => c.name === "oke zone")!;
  expect(d.state.server!.channels.find((c) => c.id === "200000000000000003")).toMatchObject({ name: "oke", parent_id: zone.id, position: 0 });
  expect(d.state.server!.channels.find((c) => c.id === "200000000000000002")).toMatchObject({ name: "oke", parent_id: null, position: 3 });
  expect((await run(["server", "import", file, "--yes"], d)).out).toBe("the lads already matches the file");
});

test("server members: a 403 says to turn on the Server Members intent; --guild takes a name", async () => {
  const denied = await run(["server", "members", "--guild", GUILD_ID], fakeDiscord({ failNext: { status: 403, body: { message: "Missing Access", code: 50001 } } }));
  expect(denied.code).toBe(2);
  expect(denied.err).toContain("stagedoor intents on members");
  const ok = await run(["server", "members", "--guild", "The Lads"]);
  expect(ok.out).toContain(`${FRIEND}  sam  nick: sam the man`);
  expect((await run(["server", "--guild", "nope"])).code).toBe(1);
});

test("server roles: highest first, with member counts and the permissions that matter", async () => {
  const r = await run(["server", "roles"]);
  expect(r.out.split("\n")[0]).toContain("daily-drip");
  expect(r.out).toContain("Mods  (300000000000000002)  #ff0000 · 1 members · shown separately\n    KickMembers, BanMembers, ManageMessages");
  expect(r.out).toContain("@everyone  (900000000000000001)  no color · 4 members");
  expect(r.out).toContain("Administrator (everything)");
});

test("server role edit: rename, recolor, and change permissions by adding and removing", async () => {
  const d = fakeDiscord();
  const r = await run(["server", "role", "edit", "@mods", "--name", "Moderators", "--color", "#5865F2", "--permissions", "+ModerateMembers,-BanMembers"], d);
  expect(r.code).toBe(0);
  expect(r.out).toContain("permissions: +ModerateMembers -BanMembers");
  const patch = d.requests.at(-1)!;
  expect(patch).toMatchObject({ method: "PATCH", path: `/guilds/${GUILD_ID}/roles/${MODS}`, body: { name: "Moderators", color: 0x5865f2 } });
  expect(BigInt(patch.body.permissions)).toBe(2n | 8192n | (1n << 40n));
  expect((await run(["server", "role", "edit", "mods", "--permissions", "+Kick,-Ban"], d)).code).toBe(1); // unknown names
  const create = await run(["server", "role", "create", "Members", "--color", "#57F287", "--hoist", "yes"], d);
  expect(create.d.requests.at(-1)?.body).toEqual({ name: "Members", color: 0x57f287, hoist: true, permissions: "0" });
});

test("server role add/remove: by member names; remove needs --yes; Discord's refusals are listed", async () => {
  const d = fakeDiscord();
  expect((await run(["server", "role", "remove", "Gamers", "sam"], d)).code).toBe(3);
  const removed = await run(["server", "role", "remove", "Gamers", "sam,tyler", "--yes"], d);
  expect(removed.out).toContain("Took @Gamers from 1 member: sam");
  expect(removed.out).toContain("already without it: tyler");
  expect(d.state.server!.members[1]!.roles).toEqual([]);
  const added = await run(["server", "role", "add", "Mods", "sam"], d);
  expect(added.out).toContain("skipped sam: Discord refused");
  expect((await run(["server", "role", "add", "daily-drip", "sam"], d)).code).toBe(1); // managed by an integration
});

test("server role move: --above lays the list out again and sends only what changes", async () => {
  const d = fakeDiscord();
  await run(["server", "role", "move", "Gamers", "--above", "Mods"], d);
  expect(d.requests.at(-1)).toMatchObject({ method: "PATCH", path: `/guilds/${GUILD_ID}/roles`, body: [{ id: MODS, position: 1 }, { id: GAMERS, position: 2 }] });
  expect((await run(["server", "role", "move", "Gamers", "--below", "@everyone"], d)).code).toBe(1);
});

test("server activity: last message and count per member, quiet ones marked; bots left out", async () => {
  const r = await run(["server", "activity", "--days", "30", "--json"]);
  const rows = JSON.parse(r.out).data.members;
  expect(rows.map((x: any) => [x.username, x.quiet, x.count])).toEqual([["tyler", true, 0], ["alex", true, 3], ["sam", false, 50]]);
  expect(rows.find((x: any) => x.username === "sam").roles).toEqual(["Gamers"]);
  expect((await run(["server", "activity", "--role", "Gamers"])).out).toContain("0 of 1 members");
});

test("server export/import: roles and who has them round-trip, so a backup undoes role changes", async () => {
  const d = fakeDiscord();
  const dir = await mkdtemp(join(tmpdir(), "stagedoor-"));
  const backup = join(dir, "before.json");
  await run(["server", "export", "--file", backup], d);
  await run(["server", "role", "edit", "Mods", "--name", "Moderators", "--permissions", "0"], d);
  await run(["server", "role", "remove", "Gamers", "sam", "--yes"], d);
  const undo = await run(["server", "import", backup, "--yes"], d);
  expect(undo.code).toBe(0);
  expect(undo.out).toContain("role @Moderators: name → Mods, permissions");
  expect(undo.out).toContain("sam: +@Gamers");
  expect(d.state.server!.roles.find((r) => r.id === MODS)).toMatchObject({ name: "Mods", permissions: "8198" });
  expect(d.state.server!.members[1]!.roles).toEqual([GAMERS]);
  expect((await run(["server", "import", backup, "--yes"], d)).out).toContain("already matches");
});

test("server channel permissions: a role's allow and deny in one channel, or --reset", async () => {
  const d = fakeDiscord();
  const r = await run(["server", "channel", "permissions", "general", "--role", "@everyone", "--deny", "SendMessages", "--allow", "ViewChannel", "--dry-run"], d);
  expect(r.out).toContain("Would set @everyone in general: +ViewChannel -SendMessages");
  expect(r.out).toContain(`[dry run] PUT /channels/200000000000000002/permissions/${GUILD_ID} {"type":0,"allow":"1024","deny":"2048"}`);
  const reset = await run(["server", "channel", "permissions", "#general", "--role", "Mods", "--reset", "--dry-run"], d);
  expect(reset.out).toContain(`[dry run] DELETE /channels/200000000000000002/permissions/${MODS}`);
  expect((await run(["server", "channel", "permissions", "general", "--role", "Mods", "--allow", "SendMessages", "--deny", "SendMessages"], d)).code).toBe(1);
});
