// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AccessGrant } from "../../shared/department-access";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Call = { path: string; init?: { method?: string; body?: string } };
const fixture = vi.hoisted(() => ({
  calls: [] as Call[],
  people: {} as Record<string, unknown>,
  members: [] as string[],
  grantError: null as string | null,
  bots: [] as Array<Record<string, unknown>>,
  plan: null as unknown,
  keyResult: null as unknown,
  configError: null as string | null,
  share: null as unknown,
}));
vi.mock("@/state/store", () => ({
  useStore: () => ({ state: { bots: fixture.bots, config: null }, dispatch: () => {} }),
  api: async (path: string, init?: { method?: string; body?: string }) => {
    fixture.calls.push({ path, init });
    if (path === "/api/people/invite" && init?.method === "POST") {
      // The server writes the grants and the lists together, or neither.
      if (fixture.configError) throw new Error(fixture.configError);
      if (fixture.grantError) throw new Error(fixture.grantError);
      const { entries, role, access } = JSON.parse(init.body!) as { entries: string[]; role: string; access: unknown };
      for (const entry of entries) {
        if (access) fixture.people[entry] = access; else delete fixture.people[entry];
      }
      if (role === "member") fixture.members = [...fixture.members, ...entries];
      return { ok: true, entries };
    }
    if (path === "/api/people/plan/key") return fixture.keyResult;
    if (path === "/api/people/plan") return fixture.plan;
    if (path === "/api/config") return { signIn: { admins: ["boss@acme.test"], members: fixture.members } };
    if (path === "/api/department-access" && init?.method === "PUT") {
      if (fixture.grantError) throw new Error(fixture.grantError);
      const { entry, access } = JSON.parse(init.body!) as { entry: string; access: unknown };
      if (access) fixture.people[entry] = access; else delete fixture.people[entry];
      return {};
    }
    if (path === "/api/department-access") return { available: true, people: fixture.people, unreadable: false };
    if (path === "/api/sidebar-sections") return { sections: ["Sales", "Finance"] };
    if (path === "/api/department-folders") return { departments: { Finance: { limited: true, folders: [] } } };
    if (path === "/api/settings/custom-domain") return { publicUrl: "https://team.acme.test" };
    if (path === "/api/share-computer") return fixture.share;
    return null;
  },
}));
const { InviteDialog } = await import("./InviteDialog");

let host: HTMLDivElement;
let root: Root;
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
const click = async (node: Element | null | undefined) => { await act(async () => { (node as HTMLElement).click(); }); await settle(); };
const type = async (input: HTMLInputElement, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};
const choose = async (select: HTMLSelectElement, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(select, value);
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
};
const dialog = () => document.body.querySelector<HTMLElement>("[data-invite-dialog]")!;
const kindLabel = (node: Element) => node.querySelector("[data-invite-kind]")?.textContent?.trim();
const radio = (label: string) => [...dialog().querySelectorAll("label")].find((node) => kindLabel(node) === label)?.querySelector("input") as HTMLInputElement;
const note = (text: string) => [...dialog().querySelectorAll("[role=note]")].filter((node) => node.textContent?.includes(text));
const item = (key: string) => dialog().querySelector<HTMLElement>(`[data-invite-item="${key}"]`)!;
const tick = (key: string) => click(item(key).querySelector("input"));
const level = (key: string) => item(key).querySelector<HTMLSelectElement>("select");
const button = (label: string) => [...dialog().querySelectorAll("button")].find((node) => node.textContent?.trim() === label || node.getAttribute("aria-label") === label)!;
const summary = () => dialog().querySelector("[data-invite-summary]")!.textContent;
const written = (call: Call) => call.init?.method === "PUT" || call.init?.method === "POST";
const writes = () => fixture.calls.filter(written).map((call) => call.path);
const body = (path: string) => JSON.parse(fixture.calls.find((call) => call.path === path && written(call))!.init!.body!);
const emailField = () => dialog().querySelector<HTMLInputElement>("input[dir=auto]")!;

const onClose = vi.fn();
const onDone = vi.fn();
async function showCollapsed(props: Partial<Parameters<typeof InviteDialog>[0]> = {}) {
  await act(async () => { root.render(createElement(InviteDialog, { open: true, onClose, onDone, ...props })); });
  await settle();
}
async function show(props: Partial<Parameters<typeof InviteDialog>[0]> = {}) {
  await showCollapsed(props);
  if (!props.edit && !props.preset) await click(button("Change"));
}
const sendButton = () => [...dialog().querySelectorAll("button")].find((node) => /^Send (\d+ )?invite/.test(node.textContent?.trim() ?? ""))!;
const send = () => click(sendButton());
const paste = (input: HTMLInputElement, text: string) => act(async () => {
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: { getData: () => text } });
  input.dispatchEvent(event);
});
const chipList = () => [...dialog().querySelectorAll("[data-invite-chip]")].map((node) => [node.getAttribute("data-invite-chip"), node.querySelector("span")!.textContent]);
const reason = () => dialog().querySelector("[data-invite-reason]")?.textContent ?? null;
const seatCards = () => [...dialog().querySelectorAll<HTMLInputElement>('[data-invite-seat="choose"] input[type=radio]')];
const seatCard = (label: string) => seatCards().find((node) => node.closest("label")!.textContent!.startsWith(label))!;
const FREE_PLAN = { applies: true, plan: "free", people: 2, limit: 5, full: false, joined: [], key: null, upgradeUrl: "https://upgrade.example/premium" };

beforeEach(() => {
  vi.stubGlobal("fetch", async () => ({ ok: false, json: async () => null }));
  fixture.calls = [];
  fixture.people = {};
  fixture.members = [];
  fixture.grantError = null;
  fixture.plan = null;
  fixture.keyResult = null;
  fixture.configError = null;
  fixture.share = null;
  fixture.bots = [
    { id: "ani", name: "Ani", section: "Sales", onlyPeopleAdded: true },
    { id: "sup", name: "Support", section: "Finance" },
    { id: "gone", name: "Gone", hidden: true },
  ];
  onClose.mockClear();
  onDone.mockClear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  delete (window as { ogb?: unknown }).ogb;
  vi.unstubAllGlobals();
  act(() => root.unmount());
  host.remove();
});

describe("the invite dialog", () => {
  it("AC-17 offers the whole team, chosen departments and chosen bots, with the whole team picked", async () => {
    await show();
    expect(dialog().querySelector("h2")!.textContent).toBe("Invite people");
    expect(dialog().querySelector("legend")!.textContent).toBe("Access");
    expect([...dialog().querySelectorAll<HTMLInputElement>('fieldset input[type="radio"]')].map((node) => kindLabel(node.closest("label")!))).toEqual(["Whole team", "Chosen departments", "Chosen bots"]);
    expect(radio("Whole team").checked).toBe(true);
    expect(summary()).toBe("They can use every bot shared with the team.");
    expect(document.activeElement).toBe(emailField());
  });

  it("AC-18 shows a level for each ticked department, Can chat first", async () => {
    await show();
    await click(radio("Chosen departments"));
    expect([...dialog().querySelectorAll("[data-invite-item]")].map((node) => node.getAttribute("data-invite-item"))).toEqual(["general", "Sales", "Finance"]);
    expect(level("Sales")).toBeNull();
    await tick("Sales");
    const select = level("Sales")!;
    expect(select.getAttribute("aria-label")).toBe("Access level for Sales");
    expect(select.value).toBe("chat");
    expect([...select.options].map((option) => option.textContent)).toEqual(["Can chat", "Can view"]);
    expect(level("Finance")).toBeNull();
  });

  it("AC-18 shows a level for each ticked bot, and leaves out a hidden bot", async () => {
    await show();
    await click(radio("Chosen bots"));
    expect(item("gone")).toBeNull();
    expect(item("ani").textContent).toContain("Sales");
    await tick("ani");
    expect(level("ani")!.value).toBe("chat");
    expect(level("sup")).toBeNull();
    expect(dialog().querySelector("input[aria-label='Find a bot']")).toBeNull();
  });

  it("says in each access option what happens to bots added later", async () => {
    await show();
    const hint = (label: string) => radio(label).closest("label")!.querySelector("span.block + span.block")?.textContent;
    expect(hint("Whole team")).toBeUndefined();
    expect(hint("Chosen departments")).toBe("Bots added to these departments later are included.");
    expect(hint("Chosen bots")).toBe("Bots added later are not included.");
  });

  it("lists the visible bots under each department, and puts the bots in the order of the departments", async () => {
    fixture.bots = [
      { id: "sup", name: "Support", section: "Finance" },
      { id: "ani", name: "Ani", section: "Sales" },
      { id: "zed", name: "Zed" },
      { id: "bo", name: "Bo", section: "Sales" },
      { id: "gone", name: "Gone", section: "Sales", hidden: true },
    ];
    await show();
    await click(radio("Chosen departments"));
    expect(item("Sales").textContent).toBe("SalesAni, Bo");
    expect(item("Finance").textContent).toBe("FinanceSupport");
    expect(item("general").textContent).toBe("GeneralZed");
    await click(radio("Chosen bots"));
    expect([...dialog().querySelectorAll("[data-invite-item]")].map((node) => node.getAttribute("data-invite-item"))).toEqual(["zed", "ani", "bo", "sup"]);
  });

  it("shows no list under a department without bots", async () => {
    await show();
    await click(radio("Chosen departments"));
    expect(item("general").textContent).toBe("General");
  });

  it("AC-18 offers a filter once there are more than eight bots", async () => {
    fixture.bots = Array.from({ length: 9 }, (_, index) => ({ id: `b${index}`, name: index === 4 ? "Zed" : `Bot ${index}` }));
    await show();
    await click(radio("Chosen bots"));
    await type(dialog().querySelector<HTMLInputElement>("input[aria-label='Find a bot']")!, "zed");
    expect(dialog().querySelectorAll("[data-invite-item]")).toHaveLength(1);
  });

  it("AC-19 turns the access off for an admin and says why", async () => {
    await show();
    await click(radio("Chosen departments"));
    await click(button("Admin"));
    expect(button("Admin").getAttribute("aria-pressed")).toBe("true");
    expect(dialog().querySelector("fieldset")!.disabled).toBe(true);
    expect(summary()).toBe("Admins see the whole team.");
    await click(button("User"));
    expect(dialog().querySelector("fieldset")!.disabled).toBe(false);
    expect(radio("Chosen departments").checked).toBe(true);
  });

  it("says what the person will see, and asks for a pick when nothing is ticked", async () => {
    await show();
    await click(radio("Chosen departments"));
    expect(summary()).toBe("Pick at least one department.");
    await tick("Sales");
    await tick("Finance");
    await choose(level("Finance")!, "view");
    expect(summary()).toBe("They can chat with the bots in Sales. They can see the bots in Finance but cannot send messages.");
    await click(radio("Chosen bots"));
    expect(summary()).toBe("Pick at least one bot.");
    await tick("ani");
    expect(summary()).toBe("They can chat with Ani.");
    await tick("sup");
    await choose(level("sup")!, "view");
    expect(summary()).toBe("They can chat with Ani. They can see Support but cannot send messages.");
  });

  it("warns once about folders and about General, and says a bot shared with some people adds this person to them", async () => {
    await show();
    await type(emailField(), "ada@acme.test");
    await click(radio("Chosen departments"));
    await tick("Sales");
    await tick("Finance");
    expect(note("can open files")).toHaveLength(1);
    expect(note("can open files")[0]!.textContent).toBe("Bots in Sales can open files outside their own folders, so this person may see that content in answers.");
    await tick("general");
    expect(note("can open files")).toHaveLength(1);
    expect(note("can open files")[0]!.textContent).toContain("Bots in General and Sales can open files");
    expect(dialog().textContent).not.toContain("Finance can open");
    expect(dialog().textContent).toContain("Bots in General, Chief of Staff too");
    await click(radio("Chosen bots"));
    await tick("sup");
    expect(note("can open files")).toHaveLength(0);
    expect(dialog().textContent).not.toContain("Inviting adds this person");
    await tick("ani");
    expect(dialog().textContent).toContain("Inviting adds this person to the people who can use Ani.");
    expect(note("can open files")).toHaveLength(1);
    expect(note("can open files")[0]!.textContent).toContain("Bots in Sales can open files");
  });

  it("shows the note for a self-hosted bot shared with some people, and confirms it in the request", async () => {
    fixture.bots = [{ id: "ani", name: "Ani", section: "Sales", visibility: { people: ["ana@acme.test"] } }, { id: "sup", name: "Support", section: "Finance", visibility: "everyone" }];
    await show();
    await type(emailField(), "Ada@Acme.test");
    await click(radio("Chosen bots"));
    await tick("sup");
    expect(dialog().textContent).not.toContain("Inviting adds this person");
    await tick("ani");
    expect(note("Inviting adds this person to the people who can use Ani.")).toHaveLength(1);
    await send();
    expect(body("/api/people/invite")).toEqual({ entries: ["ada@acme.test"], role: "member", access: { departments: [], bots: [{ id: "ani", level: "chat" }, { id: "sup", level: "chat" }] }, admitBots: true });
  });

  it("asks for each address when a domain meets a bot shared with some people, and sends nothing", async () => {
    fixture.bots = [{ id: "ani", name: "Ani", section: "Sales", visibility: { people: ["ana@acme.test"] } }];
    await show();
    await type(emailField(), "@acme.test");
    await click(radio("Chosen bots"));
    await tick("ani");
    expect(note("To give access to Ani, invite each person by their own address.")).toHaveLength(1);
    expect(dialog().textContent).not.toContain("Inviting adds this person");
    await send();
    expect(writes()).toEqual([]);
    expect(dialog().querySelector("[role=alert]")!.textContent).toBe("To give access to Ani, invite each person by their own address.");
  });

  it("AC-01 saves the access and the sign-in list in one request, then shows the link", async () => {
    await show();
    await type(emailField(), "Ada@Acme.test");
    await click(radio("Chosen bots"));
    await tick("ani");
    await choose(level("ani")!, "view");
    await send();
    expect(writes()).toEqual(["/api/people/invite"]);
    expect(body("/api/people/invite")).toEqual({ entries: ["ada@acme.test"], role: "member", access: { departments: [], bots: [{ id: "ani", level: "view" }] }, admitBots: true });
    expect(dialog().querySelector("h2")!.textContent).toBe("1 invite ready");
    expect(dialog().querySelector("code")!.textContent).toBe("https://team.acme.test/pair?email=ada%40acme.test");
    expect(dialog().textContent).toContain("Send this link to them yourself, by chat or email. They sign in with a code sent to their address.");
    expect(dialog().textContent).not.toContain("only the owner of that address");
    expect(summary()).toBe("They can see Ani but cannot send messages.");
    expect(onDone).not.toHaveBeenCalled();
    await click(button("Done"));
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("AC-01 sends chosen departments with their levels, in the order of the list", async () => {
    await show();
    await type(emailField(), "ada@acme.test");
    await click(radio("Chosen departments"));
    await tick("Finance");
    await tick("general");
    await choose(level("Finance")!, "view");
    await send();
    expect(body("/api/people/invite").access).toEqual({ departments: [{ name: "", level: "chat" }, { name: "Finance", level: "view" }], bots: [] });
  });

  it("adds an admin or a whole-team user without any access change", async () => {
    await show();
    await type(emailField(), "boss2@acme.test");
    await click(button("Admin"));
    await send();
    expect(writes()).toEqual(["/api/people/invite"]);
    expect(body("/api/people/invite")).toEqual({ entries: ["boss2@acme.test"], role: "admin", access: null });
  });

  it("AC-01 removes an older access of a person who is now invited to the whole team, in the same request", async () => {
    fixture.people = { "ada@acme.test": { departments: [{ name: "Sales", level: "chat" }], bots: [] } };
    await show();
    await type(emailField(), "ada@acme.test");
    await send();
    expect(writes()).toEqual(["/api/people/invite"]);
    expect(body("/api/people/invite")).toEqual({ entries: ["ada@acme.test"], role: "member", access: null });
    expect(fixture.people).toEqual({});
  });

  it("starts with nothing saved when the address or the pick is missing, and says what to fix", async () => {
    await show();
    expect(sendButton().disabled).toBe(true);
    expect(sendButton().textContent?.trim()).toBe("Send invites");
    expect(reason()).toBe("Add at least one email address.");
    await type(emailField(), "ada@acme.test");
    await click(radio("Chosen bots"));
    await send();
    expect(dialog().querySelector("[role=alert]")!.textContent).toBe("Pick at least one bot.");
    expect(writes()).toEqual([]);
  });

  it("does not add the person when the access cannot be saved, and shows the server's sentence", async () => {
    fixture.grantError = "That bot does not exist.";
    await show();
    await type(emailField(), "ada@acme.test");
    await click(radio("Chosen bots"));
    await tick("ani");
    await send();
    expect(dialog().querySelector("[role=alert]")!.textContent).toBe("That bot does not exist.");
    expect(writes()).toEqual(["/api/people/invite"]);
    expect(fixture.members).toEqual([]);
    expect(dialog().querySelector("h2")!.textContent).toBe("Invite people");
  });

  it("AC-20 opens with the department of the menu ticked", async () => {
    await show({ preset: { departments: ["Sales"] } });
    expect(radio("Chosen departments").checked).toBe(true);
    expect(item("Sales").querySelector<HTMLInputElement>("input")!.checked).toBe(true);
    expect(item("Finance").querySelector<HTMLInputElement>("input")!.checked).toBe(false);
    expect(summary()).toBe("They can chat with the bots in Sales.");
  });

  it("starts on chosen bots with none ticked on a shared computer, and sends nothing until one is picked", async () => {
    (window as { ogb?: unknown }).ogb = { companion: {} };
    fixture.share = { enabled: true, state: "on", address: null };
    await showCollapsed();
    expect(radio("Chosen bots").checked).toBe(true);
    expect(radio("Whole team").checked).toBe(false);
    expect(item("sup").querySelector<HTMLInputElement>("input")!.checked).toBe(false);
    expect(summary()).toBe("Pick at least one bot.");
    await type(emailField(), "ada@acme.test");
    await send();
    expect(writes()).toEqual([]);
  });

  it("keeps the whole team first on this computer while it is not shared", async () => {
    (window as { ogb?: unknown }).ogb = { companion: {} };
    fixture.share = { enabled: false, state: "off", address: null };
    await show();
    expect(radio("Whole team").checked).toBe(true);
  });

  it("AC-21 opens with the bot of the menu ticked", async () => {
    await show({ preset: { bots: ["sup"] } });
    expect(radio("Chosen bots").checked).toBe(true);
    expect(item("sup").querySelector<HTMLInputElement>("input")!.checked).toBe(true);
    expect(summary()).toBe("They can chat with Support.");
  });

  it("puts the name of a single department or bot in the title", async () => {
    await show({ preset: { departments: ["Sales"] } });
    expect(dialog().querySelector("h2")!.textContent).toBe("Invite people to Sales");
    await show({ preset: { departments: [""] } });
    expect(dialog().querySelector("h2")!.textContent).toBe("Invite people to General");
    await show({ preset: { bots: ["sup"] } });
    expect(dialog().querySelector("h2")!.textContent).toBe("Invite people to Support");
    await show({ preset: { departments: ["Sales", "Finance"] } });
    expect(dialog().querySelector("h2")!.textContent).toBe("Invite people");
    await show({ preset: { bots: ["ani", "sup"] } });
    expect(dialog().querySelector("h2")!.textContent).toBe("Invite people");
    await show({ edit: { entry: "ada@acme.test", grant: { departments: [], bots: [{ id: "ani", level: "view" }] } }, preset: { bots: ["ani"] } });
    expect(dialog().querySelector("h2")!.textContent).toBe("Change access");
  });

  it("keeps the plain title after the invite is ready", async () => {
    await show({ preset: { departments: ["Sales"] } });
    await type(emailField(), "ada@acme.test");
    await send();
    expect(dialog().querySelector("h2")!.textContent).toBe("1 invite ready");
  });

  describe("scrolling to the preset", () => {
    const scroll = vi.fn();
    beforeEach(() => {
      scroll.mockClear();
      Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: scroll });
    });
    afterEach(() => { delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView; });

    it("brings the first ticked row into view once", async () => {
      await show({ preset: { departments: ["Finance", "Sales"] } });
      expect(scroll).toHaveBeenCalledTimes(1);
      expect(scroll.mock.contexts[0]).toBe(item("Sales"));
      expect(scroll).toHaveBeenCalledWith({ block: "nearest" });
      await tick("Finance");
      expect(scroll).toHaveBeenCalledTimes(1);
    });

    it("does nothing without a preset", async () => {
      await show();
      await click(radio("Chosen departments"));
      expect(scroll).not.toHaveBeenCalled();
    });
  });

  it("Escape closes it", async () => {
    await show();
    await act(async () => { dialog().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("changing a person's access", () => {
  const grant: AccessGrant = { departments: [], bots: [{ id: "ani", level: "view" }] };

  it("opens on the chosen kind with its levels, and saves only the access", async () => {
    await show({ edit: { entry: "ada@acme.test", grant } });
    expect(dialog().querySelector("h2")!.textContent).toBe("Change access");
    expect(dialog().textContent).toContain("ada@acme.test");
    expect(dialog().querySelector("[data-invite-role]")).toBeNull();
    expect(radio("Chosen bots").checked).toBe(true);
    expect(level("ani")!.value).toBe("view");
    await choose(level("ani")!, "chat");
    await click(button("Save"));
    expect(writes()).toEqual(["/api/department-access"]);
    expect(body("/api/department-access")).toEqual({ entry: "ada@acme.test", access: { departments: [], bots: [{ id: "ani", level: "chat" }] }, admitBots: true });
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("gives the whole team back", async () => {
    await show({ edit: { entry: "ada@acme.test", grant } });
    await click(radio("Whole team"));
    await click(button("Save"));
    expect(body("/api/department-access")).toEqual({ entry: "ada@acme.test", access: null });
  });

  it("opens on departments for a person who has both, and says what saving keeps", async () => {
    await show({ edit: { entry: "@acme.test", grant: { departments: [{ name: "Sales", level: "chat" }], bots: [{ id: "ani", level: "view" }] } } });
    expect(dialog().textContent).toContain("everyone at acme.test");
    expect(radio("Chosen departments").checked).toBe(true);
    expect(dialog().textContent).toContain("This person has both departments and bots.");
  });
});

describe("inviting several people", () => {
  const ADDRESSES = "ada@acme.test, bob@acme.test; cici@acme.test\ndodo@acme.test eko@acme.test";

  it("seats AC-01 turns typed and pasted addresses into chips, whatever separates them", async () => {
    await show();
    await paste(emailField(), ADDRESSES);
    expect(chipList()).toEqual(["ada", "bob", "cici", "dodo", "eko"].map((name) => ["new", `${name}@acme.test`]));
    await type(emailField(), "fifi@acme.test,");
    expect(chipList()).toHaveLength(6);
    expect(emailField().value).toBe("");
    expect(sendButton().textContent).toContain("Send 6 invites");
  });

  it("seats AC-01 commits the text on blur and removes the last chip on Backspace", async () => {
    await show();
    await type(emailField(), "ada@acme.test");
    await act(async () => { emailField().dispatchEvent(new FocusEvent("focusout", { bubbles: true })); });
    expect(chipList()).toEqual([["new", "ada@acme.test"]]);
    await act(async () => { emailField().dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true })); });
    expect(chipList()).toEqual([]);
  });

  it("seats AC-02 marks an address that is not an email and keeps the send button off with the reason", async () => {
    await show();
    await paste(emailField(), "ada@acme.test nope");
    expect(chipList()).toEqual([["new", "ada@acme.test"], ["invalid", "nope"]]);
    expect(dialog().querySelector('[data-invite-chip="invalid"]')!.textContent).toContain("Not an email address");
    expect(sendButton().disabled).toBe(true);
    expect(reason()).toBe("Fix or remove the address marked in red.");
    await click(button("Remove nope"));
    expect(sendButton().disabled).toBe(false);
    expect(reason()).toBeNull();
  });

  it("seats AC-03 shows an address once, marks one already invited, and leaves it out of the send", async () => {
    await show();
    await paste(emailField(), "ada@acme.test ADA@acme.test boss@acme.test");
    expect(chipList()).toEqual([["new", "ada@acme.test"], ["listed", "boss@acme.test"]]);
    expect(dialog().querySelector('[data-invite-chip="listed"]')!.textContent).toContain("Already invited");
    expect(sendButton().textContent).toContain("Send 1 invite");
    await click(button("Remove ada@acme.test"));
    expect(sendButton().disabled).toBe(true);
    expect(reason()).toBe("Everyone here is already invited.");
  });

  it("seats AC-04 saves every address in one sign-in list change", async () => {
    await show();
    await paste(emailField(), ADDRESSES);
    await send();
    expect(writes()).toEqual(["/api/people/invite"]);
    expect(body("/api/people/invite")).toEqual({ entries: ["ada", "bob", "cici", "dodo", "eko"].map((name) => `${name}@acme.test`), role: "member", access: null });
  });

  it("seats AC-05 shows one link for each address and a Copy all control", async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    await show();
    await paste(emailField(), "ada@acme.test bob@acme.test");
    await send();
    expect(dialog().querySelector("h2")!.textContent).toBe("2 invites ready");
    expect(dialog().textContent).toContain("Send each person their own link yourself");
    expect([...dialog().querySelectorAll("[data-invite-sent] code")].map((node) => node.textContent)).toEqual([
      "https://team.acme.test/pair?email=ada%40acme.test",
      "https://team.acme.test/pair?email=bob%40acme.test",
    ]);
    await click(button("Copy all links"));
    expect(writeText).toHaveBeenCalledWith("ada@acme.test — https://team.acme.test/pair?email=ada%40acme.test\nbob@acme.test — https://team.acme.test/pair?email=bob%40acme.test");
    await click(button("Done"));
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it("seats AC-06 offers Free and Premium on the free plan, and says how many free seats are left", async () => {
    fixture.plan = FREE_PLAN;
    await show();
    expect(dialog().textContent).toContain("Seat");
    expect(seatCards().map((node) => node.closest("label")!.textContent)).toEqual([expect.stringContaining("3 of 5 free seats left"), expect.stringContaining("Unlimited people")]);
    expect(seatCard("Free").checked).toBe(true);
    await paste(emailField(), "ada@acme.test");
    expect(sendButton().disabled).toBe(false);
  });

  it("seats AC-07 turns Free off when the addresses need more seats than are left, and says how many to remove", async () => {
    fixture.plan = FREE_PLAN;
    await show();
    await paste(emailField(), "a@acme.test b@acme.test c@acme.test d@acme.test");
    expect(seatCard("Free").disabled).toBe(true);
    expect(seatCard("Premium").checked).toBe(true);
    expect(dialog().textContent).toContain("Free has room for 3 more. Remove 1 of these addresses, or pick Premium.");
    await click(button("Remove d@acme.test"));
    expect(seatCard("Free").disabled).toBe(false);
    expect(seatCard("Free").checked).toBe(true);
  });

  it("seats AC-07 defaults to Premium when no free seat is left", async () => {
    fixture.plan = { ...FREE_PLAN, people: 5, full: true };
    await show();
    expect(seatCard("Premium").checked).toBe(true);
    expect(dialog().textContent).toContain("All 5 free seats are taken");
  });

  it("seats AC-08 asks for a Premium key when Premium is chosen, and keeps send off with the reason", async () => {
    fixture.plan = FREE_PLAN;
    await show();
    await paste(emailField(), "ada@acme.test");
    await click(seatCard("Premium"));
    const link = dialog().querySelector<HTMLAnchorElement>("[data-invite-premium] a")!;
    expect(link.getAttribute("href")).toBe("https://upgrade.example/premium");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(dialog().querySelector("#invite-plan-key")).not.toBeNull();
    expect(sendButton().disabled).toBe(true);
    expect(reason()).toBe("Paste your Premium key to send these invites.");
  });

  it("seats AC-09 shows the seat as Premium and turns send on once the key is saved", async () => {
    fixture.plan = FREE_PLAN;
    fixture.keyResult = { ...FREE_PLAN, plan: "premium", key: { state: "active", source: "settings", endsOn: "2027-06-30", daysLeft: 200 } };
    await show();
    await paste(emailField(), "ada@acme.test");
    await click(seatCard("Premium"));
    await type(dialog().querySelector<HTMLInputElement>("#invite-plan-key")!, "KEY-123");
    await click(button("Save"));
    expect(body("/api/people/plan/key")).toEqual({ key: "KEY-123" });
    expect(seatCards()).toHaveLength(0);
    expect(dialog().querySelector('[data-invite-seat="included"]')!.textContent).toContain("Premium");
    expect(sendButton().disabled).toBe(false);
    await send();
    await click(button("Done"));
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it("seats AC-09 tells the page about a saved key when the dialog is closed without sending", async () => {
    fixture.plan = FREE_PLAN;
    fixture.keyResult = { ...FREE_PLAN, plan: "premium", key: { state: "active", source: "settings", endsOn: "2027-06-30", daysLeft: 200 } };
    await show();
    await click(seatCard("Premium"));
    await type(dialog().querySelector<HTMLInputElement>("#invite-plan-key")!, "KEY-123");
    await click(button("Save"));
    await click(button("Cancel"));
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it("seats AC-10 shows the monthly price on the Premium option", async () => {
    fixture.plan = { ...FREE_PLAN, premiumPrice: { amount: 12345, currency: "IDR", interval: "month" } };
    await show();
    expect(seatCard("Premium").closest("label")!.textContent).toContain("Rp12.345 / month");
    expect(seatCard("Free").closest("label")!.textContent).toContain("Rp0");
  });

  it("seats AC-11 shows Premium without a price when the price is unknown", async () => {
    fixture.plan = FREE_PLAN;
    await show();
    const text = seatCard("Premium").closest("label")!.textContent!;
    expect(text).toContain("Unlimited people");
    expect(text).not.toContain("Rp");
    await paste(emailField(), "ada@acme.test");
    expect(sendButton().disabled).toBe(false);
  });

  it("seats AC-12 shows the seat as included on Premium and on an unlimited licence, with no choice", async () => {
    fixture.plan = { ...FREE_PLAN, plan: "premium", people: 9, key: { state: "active", source: "settings", endsOn: "2027-06-30", daysLeft: 200 } };
    await show();
    expect(seatCards()).toHaveLength(0);
    expect(dialog().querySelector('[data-invite-seat="included"]')!.textContent).toContain("Ends");
    await paste(emailField(), "a@acme.test b@acme.test c@acme.test d@acme.test e@acme.test f@acme.test");
    expect(sendButton().disabled).toBe(false);
    fixture.plan = { ...FREE_PLAN, plan: "unlimited" };
    await act(async () => { root.render(null); });
    await show();
    expect(seatCards()).toHaveLength(0);
    expect(dialog().querySelector('[data-invite-seat="included"]')!.textContent).toBe("Unlimited people");
  });

  it("seats AC-13 shows no Seat section where the place does not decide who signs in", async () => {
    fixture.plan = { ...FREE_PLAN, applies: false };
    await show();
    expect(dialog().textContent).not.toContain("Seat");
    expect(dialog().querySelector("[data-invite-seat]")).toBeNull();
    await paste(emailField(), "ada@acme.test");
    expect(sendButton().disabled).toBe(false);
  });

  it("seats AC-14 shows the error and keeps every address when the save is refused", async () => {
    fixture.configError = "The list could not be saved.";
    await show();
    await paste(emailField(), "ada@acme.test bob@acme.test");
    await send();
    expect(dialog().querySelector("[role=alert]")!.textContent).toBe("The list could not be saved.");
    expect(chipList()).toEqual([["new", "ada@acme.test"], ["new", "bob@acme.test"]]);
    expect(dialog().querySelector("h2")!.textContent).toBe("Invite people");
    expect(sendButton().disabled).toBe(false);
  });

  it("seats AC-15 applies the role and the access to every address", async () => {
    await show();
    await paste(emailField(), "ada@acme.test bob@acme.test");
    await click(radio("Chosen bots"));
    await tick("ani");
    await choose(level("ani")!, "view");
    await send();
    expect(writes()).toEqual(["/api/people/invite"]);
    expect(body("/api/people/invite")).toEqual({ entries: ["ada@acme.test", "bob@acme.test"], role: "member", access: { departments: [], bots: [{ id: "ani", level: "view" }] }, admitBots: true });
  });

  it("seats AC-15 gives every address the admin role", async () => {
    await show();
    await paste(emailField(), "ada@acme.test bob@acme.test");
    await click(button("Admin"));
    await send();
    expect(body("/api/people/invite")).toEqual({ entries: ["ada@acme.test", "bob@acme.test"], role: "admin", access: null });
  });

  it("starts with the access folded to one line and opens it on Change", async () => {
    await showCollapsed();
    expect(dialog().querySelector("[data-invite-access-line]")!.textContent).toBe("Whole team");
    expect(dialog().querySelector("fieldset")).toBeNull();
    await click(button("Change"));
    expect(radio("Whole team").checked).toBe(true);
  });
});
