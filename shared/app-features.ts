import { GITHUB_APP_TOOL_NAMES } from "./github-app.ts";

/** One thing the app offers, in the words the person sees. A bot reads this catalog (app_settings action=features)
 * to answer where something is and what it does, so a page, tab, agent tool, slash command or release note with
 * no entry is a gap the drift test reports. */
export interface AppFeature {
  id: string;
  /** The product word the person sees. */
  name: string;
  /** Where the person finds it; never a menu path that does not exist. */
  place: string;
  /** What it is and how it differs from the feature next to it, in at most 240 characters. */
  does: string;
  /** Agent tools a bot calls for this feature. */
  tools?: readonly string[];
  /** Release note item ids that announce this feature. */
  releaseNotes?: readonly string[];
  /** Built-in slash commands of the composer. */
  slashCommands?: readonly string[];
  /** Views of the Automations page. */
  automationViews?: readonly string[];
  /** Kinds of row in the @ list of the chat box. */
  mentionRows?: readonly string[];
}

export const APP_FEATURE_DOES_MAX = 240;

/** Agent tools that no person sees or asks about by name. */
export const INTERNAL_AGENT_TOOLS: ReadonlySet<string> = new Set(["tool_result_read", "suggest_replies", "suggest_tasks"]);

export const APP_FEATURES: readonly AppFeature[] = [
  {
    id: "chat-preview",
    name: "Chat preview",
    place: "Settings → Appearance → View",
    does: "Compare Simple, Advanced and Panel. Try sample conversations with Iris, Milo or Kiri without sending messages. Undo restores your previous view.",
    releaseNotes: ["settingsChatPreview"],
  },
  {
    id: "panel-mode",
    name: "Panel mode",
    place: "Settings → Appearance → View",
    does: "Shows three panes: departments with their rooms and bots, the threads of the chosen bot or room with a status and time, and the chat. A click on a bot or room opens the thread you last had there. Kept on this device.",
    releaseNotes: ["settingsViews"],
  },
  {
    id: "install-on-my-server",
    name: "Install on my server",
    place: "The + button at the end of the places list, then Connect to a server, then Install on my server (desktop app only)",
    does: "Signs in to a server of the person's own once, installs the app on it and adds it to the places list. The sign-in is used once and never saved. It is different from connecting to a server that already runs the app.",
    releaseNotes: ["installOwnServer", "serverRename", "serverSetupGuide", "serverSelfUpdate", "serverUpdateUnstuck"],
  },
  {
    id: "thread-trash",
    name: "Trash",
    place: "Settings → Data → Trash, or Trash in the + menu of the sidebar; Undo shows for 8 seconds after a delete",
    does: "A deleted thread stays in the Trash for 30 days. Restore brings it back with its messages and files. Delete now removes it for good. Only people can empty it; bots cannot see it.",
    releaseNotes: ["threadTrash"],
  },
  {
    id: "create-server-at-hetzner",
    name: "On a new server Seira makes for me at Hetzner",
    place: "The + button at the end of the places list, then Connect to a server, then Install on my server, then On a new server Seira makes for me at Hetzner (desktop app only)",
    does: "Creates a server in your Hetzner Cloud project, installs Seira and adds the server to your places. Hetzner bills you for the server.",
    releaseNotes: ["serverSetupKey"],
  },
  {
    id: "thread-keys",
    name: "Thread keys",
    place: "The keyboard shortcuts list (Ctrl or Cmd with /, or ?), under Navigation",
    does: "Alt with the up or down arrow opens the previous or next thread of the open bot or room. Add Shift to jump to the next thread that waits on you or is unread. Alt with left or right goes back or forward.",
  },
  {
    id: "arrange-places",
    name: "Arrange your places",
    place: "The list of places at the left edge of the desktop app: drag a tile, or right-click it",
    does: "Drag a place to a new spot in its group, or use Move up and Move down. Pick an icon or a colour for it. Reset order brings back the default order. Kept on this device only.",
    releaseNotes: ["placesRail"],
  },
  {
    id: "hide-this-computer",
    name: "Hide This computer",
    place: "Settings → Updates & help → Your computers (desktop app, Advanced or Panel)",
    does: "A switch, Use this app only for my servers, hides This computer from the places list and the Server menu. It works only when a saved server exists. The data on this computer stays.",
    releaseNotes: ["hideThisComputer"],
  },
  {
    id: "memory-for-bots",
    name: "Memory for bots",
    place: "Settings → You and your bots → Limits (Advanced or Panel)",
    does: "All bot work on this computer shares one memory limit, so a heavy task cannot use the memory your other apps need. Set the number of GB, or leave it empty for Auto.",
    releaseNotes: ["memoryForBots"],
  },
  {
    id: "power",
    name: "Power button",
    place: "The power button at the bottom of the sidebar, in the desktop app and on a self-hosted server's page",
    does: "Hold Shut down or Restart to quit or restart the app. Restart to update installs a ready update. Pause every bot stops all bot work, with Undo. On a self-hosted server's page, admins get Restart and Update for the server.",
    releaseNotes: ["powerButton"],
  },
  {
    id: "automations",
    name: "Automations",
    place: "Automations in the sidebar: the List and Calendar views of routines",
    does: "Routines decide when a bot works: on a schedule, on an app event, or on a webhook call. A routine can also run a workflow. The Calendar shows when each one runs by Day, Week or Month; drag a coming card to move it.",
    tools: ["trigger_info", "trigger", "delete_trigger"],
    automationViews: ["list", "calendar"],
    releaseNotes: ["sleepWhenIdle"],
  },
  {
    id: "workflows",
    name: "Workflows",
    place: "Automations → Workflows",
    does: "Build steps on the canvas or select Draw as workflow on a reply. Start workflows from routines, webhooks or app events. Use rules without AI or add bot steps. Review agent proposals and compare sample results before you save.",
    tools: ["workflow"],
    releaseNotes: ["workflows", "drawFromReply", "botWorkflows", "workflowRules", "workflowCardText"],
    automationViews: ["workflows"],
  },
  {
    id: "whiteboard",
    name: "Whiteboard",
    place: "The + button of the message box, then Whiteboard (Advanced mode: the board button next to the + button); a Whiteboard card in the chat; the Library tab of a bot's panel; Open whiteboard in the search box (Ctrl or Cmd + K)",
    does: "A shared drawing board of one chat: stickies, shapes, arrows, text, pen lines, frames, images and tables. The person and the bot draw on it together. Each bot change shows as a card in the chat with Undo.",
    tools: ["whiteboard"],
    releaseNotes: ["nativeWhiteboard"],
  },
  {
    id: "waits",
    name: "Waits",
    place: "in the chat where the bot set the wait",
    does: "A bot tells the person in one chat when something happens, such as a page change or a time. No AI runs while it waits. A wait ends once; a routine repeats.",
    tools: ["wait_until", "list_waits", "cancel_wait"],
  },
  {
    id: "slash-menu",
    name: "The / list",
    place: "the chat box: type /",
    does: "Lists the skills of the bot and the built-in commands: /goal, /learn, /setup, /burst and /todo. A skill runs for one message when its name follows the slash. /todo adds a todo to the Board.",
    slashCommands: ["goal", "learn", "setup", "burst", "todo"],
    tools: ["burst"],
  },
  {
    id: "todo-from-message",
    name: "Todo from a message",
    place: "the Message actions menu of a message, or /todo in the chat box",
    does: "Make a todo from selection and Make a todo from message put a todo on the Board, with the message as its source. A chip under the message shows its place. /todo adds one without a message.",
  },
  {
    id: "mention-menu",
    name: "The @ list",
    place: "the chat box: type @",
    does: "Lists other bots, the connected apps and MCP servers this bot can use, teammates, and @devs. In a direct chat, tagging an app or a server asks the bot to use it for that message.",
    mentionRows: ["agent", "app", "mcp", "person", "team", "channel", "devs"],
    releaseNotes: ["appsInChat"],
  },
  {
    id: "emoji-menu",
    name: "The : list",
    place: "the chat box: a colon and two letters of an emoji name, such as :fi",
    does: "Suggests emoji by name, such as 🔥 for :fi. Enter or a click puts one in, and a full :fire: turns into its emoji. The emoji used most on this device come first.",
  },
  {
    id: "bots",
    name: "Bots and teams",
    place: "the Bots list in the sidebar; New bot",
    does: "Each bot has its own name, instructions, model and folder. A Chief of Staff adds specialists and sets up teams. A department groups bots, and a Chief can remove an empty one.",
    tools: ["list_bots", "create_bot", "list_team_setup", "list_team_library", "propose_team_setup", "propose_bot_deletion", "suggest_team", "propose_profile", "propose_team_memory", "share"],
    releaseNotes: ["sendSetting", "teamSuggestion", "mascotMovement"],
  },
  {
    id: "folder-access",
    name: "Folder access",
    place: "a bot's panel, Other folders; Advanced bot settings, Access; the menu of a department on the map, Folders",
    does: "An admin picks which folders a bot or a whole department may use, each read-only or Can change, and can limit a bot to only those folders, which on Linux its commands obey too. A bot gets its department's folders plus its own.",
    releaseNotes: ["chosenFolders", "apiBotFileTools"],
  },
  {
    id: "people-access",
    name: "People and access",
    place: "On a self-hosted server with email sign-in, in a browser or in the desktop app through Connect to a server: Settings → People, or Invite to this department / Invite to this bot in a department's or bot's menu. On a Team Cloud: People in the sidebar → Invite someone, which opens the team's People page on Seira Cloud; in Settings → People → Bot access, By person (an admin) opens one member, where Change access limits them to departments and bots, and Set access before they join does the same for an address that has not joined. The desktop app's own computer: Settings → People has a Share this computer card; turn it on and the invite works from there",
    does: "An admin invites several people at once by email or @domain, as admin or user, on a Free or Premium seat, and can give a one-time sign-in code with a QR code. A bot can invite, change or remove people; the admin taps Apply.",
    releaseNotes: ["departmentAccess", "inviteChosen", "emailCodes", "removedStaysOut", "inviteAnywhere", "inviteSeats", "emailCodesSeira", "limitMemberAccess"],
  },
  {
    id: "cloud-team-people",
    name: "Seira Cloud team people",
    place: "Settings → Plan & billing in the desktop app, on this computer, signed in to Seira Cloud",
    does: "A team's Super admin or Admin sees its people, waiting invites and seats there, invites several people at once as Admin or User, cancels invites and removes people. A user sees the team and the role. No team: Start a team.",
    releaseNotes: ["cloudTeamInvite"],
  },
  {
    id: "premium-key",
    name: "Premium key",
    place: "Settings → People, on a self-hosted server",
    does: "A self-hosted server lets up to 5 people sign in by email for free. An admin adds a Premium key there for unlimited people. Every feature is the same on every plan.",
    releaseNotes: ["peopleLimit"],
  },
  {
    id: "handoffs",
    name: "Threads and handoffs",
    place: "Bot threads in the sidebar",
    does: "A bot can hand work to another bot, open a separate thread on itself, or run parts of one job in parallel. Each thread has its own history and shows in the sidebar.",
    releaseNotes: ["linkedServerName"],
    tools: ["coordinate_bots", "assignment_status", "retry_thread", "list_room_targets", "start_thread", "list_threads", "close_thread", "rename_thread", "post_to_thread", "burst"],
  },
  {
    id: "bot-last-thread",
    name: "Open a bot where you left off",
    place: "a bot's tile or row in the sidebar; the + menu at the top of the sidebar",
    does: "A click on a bot opens the thread the person last had open with it. A badge counts its threads that need a look. Right-click a tile for New thread, recent threads and All threads…. The + menu has New thread with….",
  },
  {
    id: "rooms",
    name: "Group chats",
    place: "Group chats in the sidebar",
    does: "A shared chat where several bots and people talk together. A bot can post to a group chat it belongs to.",
    tools: ["list_rooms", "post_to_room", "manage_room"],
    releaseNotes: ["pictures", "roomThreadRead"],
  },
  {
    id: "chats",
    name: "Chats",
    place: "a conversation with a bot",
    does: "Replies show code with a copy control, and an activity card with the tools the bot used. Long chats open at the newest messages and load older ones when the person scrolls up. Ctrl or Cmd with K finds threads by title.",
    releaseNotes: ["copyCode", "longChats", "turnActivity", "fullChat", "taskSuggestions", "formatShortcuts", "paletteThreads", "emojiShortcodes", "paletteNavigation", "paletteActions", "physicalShortcuts", "paletteIcons"],
  },
  {
    id: "skills",
    name: "Skills",
    place: "Bot settings → Skills for one bot. In Advanced or Panel, open Settings → You and your bots → Skills library if the library is enabled.",
    does: "A SKILL.md file tells a bot how to do one kind of work. A bot can write a skill or import one from GitHub. Built-in skills load by keyword. The library can share a skill with several bots.",
    tools: ["skills_list", "skill_manage"],
    releaseNotes: ["creativeSkills", "skillDrafts"],
  },
  {
    id: "mcp-servers",
    name: "MCP servers",
    place: "Apps → MCP servers",
    does: "Tool servers the person adds to give bots more abilities. They are separate from Connected apps such as Gmail, which the person signs in to. Tag one with @ in a direct chat.",
    tools: ["mcp_server"],
    releaseNotes: ["antigravityMcp"],
  },
  {
    id: "connected-apps",
    name: "Connected apps",
    place: "Connect apps in the sidebar, labelled Apps after you connect an account. Set permissions in Bot settings → Access → Connected apps.",
    does: "Accounts such as Gmail, Calendar, Slack or Notion that the person connects so bots can use them. Select Connect on an app, then sign in with the link Seira gives. Tag one with @ in a direct chat.",
    releaseNotes: ["connectOneClick", "appsConnected", "socialRepliz", "gmailAttachment"],
  },
  {
    id: "featured-popular-apps",
    name: "Featured and Popular apps",
    place: "Apps → All apps, the Featured and Popular sections at the top",
    does: "Featured shows the one-click cards of hosted MCP apps. Popular shows up to four apps that the bots here used most in the last 7 days. It appears once a bot has used an app.",
    releaseNotes: ["appsFeatured", "wapilotLogo"],
  },
  {
    id: "settings",
    name: "Settings",
    place: "The profile menu at the bottom of the sidebar → Settings. In the desktop app, press Cmd+, on macOS or Ctrl+, on Windows and Linux.",
    does: "Manage appearance, language, bot defaults, AI providers, approval history, memory and keys. Ask a bot to change a setting. Some changes offer Undo and others need Apply. You control keys and owner-only settings.",
    tools: ["app_settings"],
    releaseNotes: ["updateCheckHonest", "uiMap", "placeCard", "botSettings", "linuxUpdateWaits", "settingsSearch"],
  },
  {
    id: "theme-gallery",
    name: "Theme gallery",
    place: "Settings → Appearance → Theme, the Popular, Seira and Your themes cards",
    does: "Ten popular themes (Catppuccin, Tokyo Night, Dracula, One Dark, Nord, Gruvbox, Rosé Pine, Solarized, Ayu, Night Owl) and Seira's own skins, as cards. One tap wears it in every window. A bot wears one with set_theme.",
    tools: ["app_settings"],
    releaseNotes: ["themeGallery"],
  },
  {
    id: "theme-card",
    name: "Theme card",
    place: "in the conversation, below a bot's message",
    does: "A theme a bot makes can show as a card with a light and a dark picture. Wear it puts it on in every window with Undo, Save keeps it in Your themes, Try another asks for a new one. A bot offers it with show_theme.",
    releaseNotes: ["themeCard"],
    tools: ["app_settings"],
  },
  {
    id: "ai-theme-maker",
    name: "Make a theme with AI",
    place: "Settings → Appearance, the card at the top of the theme gallery",
    does: "The active bot makes three themes, each with a light and a dark look, from a sentence, a picture or a brand colour. Try one on in this window, refine it with a tap, then keep it or undo it. Every theme keeps its text readable.",
    releaseNotes: ["aiThemes"],
  },
  {
    id: "text-size",
    name: "Text size",
    place: "Settings → Appearance → Text size (desktop app); the View menu; Ctrl or Cmd with plus, minus or 0",
    does: "Makes the whole app larger or smaller, from 90 % to 200 %, on this device. A bot can read and set it as appearance.textSize, with a number such as 1.25.",
    releaseNotes: ["textSize"],
  },
  {
    id: "bot-dock",
    name: "Pinned bots on the right",
    place: "Settings → Appearance, the Pinned bots on the right switch (needs a wide window)",
    does: "Off by default. Shows your pinned bots as avatars down the right edge of the window, with a mark for work or unread. A click opens the chat. It only shows them: pin and unpin in the sidebar. Kept on this device.",
    releaseNotes: ["botDock"],
  },
  {
    id: "turn-ruler",
    name: "Turn ruler",
    place: "the start edge of a 1:1 chat or a room, beside the messages (from 4 turns, not at phone width)",
    does: "One short line per turn. Pointing at a line or focusing it shows the turn's prompt and the start of its answer; a click or Enter jumps to that message. The lit line is the turn on screen. A failed turn is red and a running one pulses.",
    releaseNotes: ["turnRuler"],
  },
  {
    id: "ai-engines",
    name: "AI engines",
    place: "Settings → AI → Providers. To add a key, search Settings for its name, such as Mistral API key.",
    does: "The AIs that bots use, by plan or by key. Each Claude account is its own AI and keeps its own approvals. To share work across several of them, use the AI pool.",
    releaseNotes: ["claudeAccounts", "flatpakEngine", "aiSettings", "providerMenu", "providerInUse", "moveHideTarget", "freeAiFirst", "antigravitySignedIn", "antigravityCli", "opencodeSecurity"],
  },
  {
    id: "ai-pool",
    name: "AI pool",
    place: "Settings → AI → AI pool",
    does: "Shares work across two to ten AIs, such as several Claude accounts and Codex, so one plan's limit lasts longer: balance usage, take turns, or go in order. A bot sets it when you ask; only you add a pay-per-use AI.",
    releaseNotes: ["aiPool", "aiPoolEasy", "aiPoolBot"],
  },
  {
    id: "models",
    name: "Models and usage",
    place: "the model choice of a bot; Settings → AI; the usage ring at the bottom of the sidebar",
    does: "A bot runs on one engine and model. A bot can read the model choices and each AI account's usage limits, and can ask to switch its own model. A ring in the sidebar shows how much of the AI plan is left.",
    tools: ["list_models", "propose_model", "usage_limits"],
    releaseNotes: ["usageRing", "modelForAllBots", "laterBackups", "modelMenuPosition"],
  },
  {
    id: "machine-budget",
    name: "Heavy work and team size on this computer",
    place: "a bot's own work; Settings → You and your bots → Limits (Advanced or Panel); the new bot dialog; the team suggestion card",
    does: "Before heavy work or a big new team, Seira checks this computer. When it is too big, the bot tells you first. Settings shows what this computer can carry; a short note appears when many bots would wait.",
    tools: ["machine_budget"],
    releaseNotes: ["capacity"],
  },
  {
    id: "rhythm-for-bots",
    name: "Your rhythm for bots",
    place: "A bot's answers after about 5 days of use. See Settings → You and your bots → Your rhythm (Advanced or Panel, personal workspaces).",
    does: "A bot can tell when you usually start and stop, reply fast or have meetings, learned from when you use Seira. It keeps times only, never your words, and tells only the bots in your own chats. Bots get nothing while Learn my rhythm is off.",
    tools: ["person_rhythm"],
  },
  {
    id: "routing",
    name: "Routing and extraction",
    place: "Settings → AI → Routing and extraction (Advanced or Panel)",
    does: "Small, fast models that pick which bot answers in an Auto room and read values out of emails. One provider is picked: Cloudflare Workers AI, TypeSafe Jev, OpenRouter, a custom endpoint, or the Cloud plan's.",
  },
  {
    id: "profile",
    name: "Your profile",
    place: "Settings → You and your bots → About you (Advanced or Panel)",
    does: "The person's name, photo and look. A new person gets a random look, and Shuffle gives another.",
    releaseNotes: ["personLook"],
  },
  {
    id: "passkeys",
    name: "Passkeys",
    place: "Settings → You and your bots → About you (Advanced or Panel), for a person who signed in with email on a self-hosted server. The pair page also shows Sign in with a passkey",
    does: "Sign in to the server with a fingerprint, face or device PIN instead of an emailed code. Add one in the minutes after an email sign-in. It works only at the server's https address. Remove it any time.",
    releaseNotes: ["passkeySignIn"],
  },
  {
    id: "phone-push",
    name: "Alerts when the phone app is closed",
    place: "Settings → Phone & devices → Alerts when the phone app is closed",
    does: "Wakes the closed phone app for approvals, questions, sign-ins and finished replies. Off until the person turns it on. The alert holds names and the kind of alert, never the message.",
    releaseNotes: ["phonePush"],
  },
  {
    id: "paired-devices",
    name: "Paired devices",
    place: "Settings → Phone & devices → Paired",
    does: "The phones and computers paired with this server. Rename gives a device its own name, so two of the same model are easy to tell apart. Revoke ends its access.",
    releaseNotes: ["renameDevices"],
  },
  {
    id: "computers",
    name: "Computers",
    place: "the Computer tab of a bot's panel",
    does: "Where a bot works with a screen, a browser or files: this computer, a Cloud desktop, a shared desktop or its own Local VM.",
    tools: ["select_computer", "list_shared_computers", "shared_computer", "vm_exec", "ask_for_computer"],
    releaseNotes: ["boatGone", "browserSignIn", "cloudComputerDocker"],
  },
  {
    id: "pages-apps",
    name: "Pages and apps",
    place: "Published apps in the sidebar",
    does: "A page or a small app that a bot made and put online at a link. Publishing needs the person's request. Hosting of apps is part of a Cloud plan.",
    tools: ["publish_page", "unpublish_page", "publish_app", "check_app_hosting"],
  },
  {
    id: "widgets",
    name: "Widgets",
    place: "in the chat itself",
    does: "A small interactive piece that a bot shows in a chat: a tap-to-answer question, or a small web page the person can point at to change.",
    tools: ["show_widget", "show_html", "create_options_card"],
  },
  {
    id: "files",
    name: "Files",
    place: "Files in the sidebar",
    does: "A bot attaches a finished file to the chat so the person can preview and download it.",
    tools: ["attach_file"],
    releaseNotes: ["textPreview", "htmlPreviewErrors"],
  },
  {
    id: "secrets",
    name: "Credentials and sign-in",
    place: "a secure card in the chat",
    does: "A bot asks for a secret on a secure card, never in the chat. It can ask the person to sign in to a site, or use a saved login.",
    tools: ["request_credential", "request_sign_in", "fill_login"],
  },
  {
    id: "memory",
    name: "Memory",
    place: "the Memory section of the bot's own settings (click the bot's name at the top of its chat)",
    does: "What a bot remembers between tasks: a long-term memory file, a daily log, and search of its earlier chats.",
    tools: ["memory_update", "memory_log", "session_search"],
  },
  {
    id: "research",
    name: "Research and extraction",
    place: "in the chat; the person turns research on in the bot's settings",
    does: "A bot can read X posts, look up companies and people through paid research calls, pull typed values from text or an image, and ask a decision model typed questions.",
    tools: ["x_search", "research_search", "research_endpoint", "research_call", "decide", "extract"],
  },
  {
    id: "images-voice",
    name: "Images and voice",
    place: "in the chat",
    does: "A bot can make an image, change an existing image from an instruction, or send a spoken voice note.",
    tools: ["generate_image", "edit_image", "send_voice_note"],
    releaseNotes: ["codexImages"],
  },
  {
    id: "meetings",
    name: "Meetings",
    place: "in the chat; the bot joins a call from its link",
    does: "A bot joins a video call, posts in its chat, and writes the notes. It needs a Cloud computer. A Live call is different: it is a spoken call with the bot itself.",
    tools: ["join_meeting", "meeting_status", "post_in_meeting_chat", "leave_meeting", "post_meeting_notes"],
  },
  {
    id: "live-calls",
    name: "Live calls",
    place: "a Live call in a chat",
    does: "A spoken call with a bot. A spoken yes approves a command only after the bot says all of it, flags included. A Claude Code bot also gets the rest of what was said on the call as background.",
    releaseNotes: ["liveYes"],
  },
  {
    id: "call-view",
    name: "Call view",
    place: "the full screen that opens in the chat when you call a bot",
    does: "Shows the bot while the call rings, then the call time and what the bot is doing. Mute, Captions, Call voice, Minimize and Hang up sit under the face. Esc hangs up. It works for Take turns and Live.",
    releaseNotes: ["callView"],
  },
  {
    id: "call-pill",
    name: "Call pill",
    place: "the bar at the top of the chat area while a call is minimized, in every chat",
    does: "Keeps a call within reach while you work in any chat. Click the face or the name to open the call view again. It has Call voice, Captions, Mute and Hang up.",
  },
  {
    id: "call-voice",
    name: "Call voice",
    place: "the Call voice button in the call view or on the call pill",
    does: "Sets the speed, the voice and the language of calls with one bot. It shows only what the call service can do. A change is saved on that bot and used on its next call; some changes start with the next reply.",
  },
  {
    id: "board",
    name: "Board",
    place: "Board in the sidebar, above Automations",
    does: "Shows all bot work in To do, Working, Needs you and Done, by column or by bot. New todo, Add a todo or the N key adds work, by default for the Chief, now, later or on chosen days. Open a card to answer, start, stop, finish or follow up.",
    tools: ["board_close", "todo_add", "todo_list", "todo_assign", "todo_update"],
    releaseNotes: ["board", "boardDone", "boardTodos", "boardQuickTodo"],
  },
  {
    id: "inbox",
    name: "Inbox",
    place: "Your inbox under People in the sidebar",
    does: "Where a bot leaves news for the person, or a message for a teammate. Repeated updates group into one card, Done all news keeps questions, and a summary card covers unread news. The Inbox options menu picks who writes it.",
    tools: ["message_person", "list_unread_notifications", "mark_notifications_read"],
    releaseNotes: ["inboxFirst", "inboxKeepsThreads"],
  },
  {
    id: "bug-reports",
    name: "Bug reports",
    place: "under the reply that hit an error",
    does: "When Seira hits an error of its own, a draft report waits under the reply. It goes to the Seira team only when the person selects Send report.",
    tools: ["report_bug"],
    releaseNotes: ["bugReport", "bugReportReadable"],
  },
  {
    id: "ai-import",
    name: "Move from another AI",
    place: "Settings → Import & export → Bring things in → Move from another AI",
    does: "Brings the persona, memories, skills, tools, routines and chats of ChatGPT, Claude.ai, Claude Code, Hermes or OpenClaw into Seira. Hermes on another computer makes one file from copied steps. The person reviews it first.",
    releaseNotes: ["aiImport", "hermesExport"],
  },
  {
    id: "backups",
    name: "Backups",
    place: "Settings → Import & export → Take things out → Export full backup",
    does: "A full backup of chats, bots and settings. Backup files end in .seirabackup, and older backup files still open.",
    releaseNotes: ["backupName", "backupParts", "backupCheck", "backupSizes", "restoreChecklist"],
  },
  {
    id: "whats-new",
    name: "What's new",
    place: "the menu under the person's name at the bottom of the sidebar",
    does: "After an update, a short note says what changed. The person sees it once and can open it again from this menu.",
    releaseNotes: ["whatsNew"],
  },
  {
    id: "app",
    name: "The Seira app",
    place: "the whole app",
    does: "The app is named Seira everywhere. Chats, bots and settings carry over from earlier names. The window shows right away at start.",
    releaseNotes: ["seiraName", "fasterStart", "linuxDesktop", "windowRecovers", "appIcon", "storeTools", "securityFixes", "securityFixes201", "securityFixes203", "securityFixes204", "cloudCancelFeedback", "cloudClockState", "dataDirStart", "deleteEverything", "securityFixes205", "securityFixes206", "waylandNote"],
  },
  {
    id: "crash-reports",
    name: "Send crash reports",
    place: "Settings → General → Privacy (the switch is in the desktop app only)",
    does: "On by default. When Seira stops working, the desktop app sends the app version, system type and where its code failed. Never messages, files or names. It is a different switch from Usage analytics.",
  },
  {
    id: "glance",
    name: "Glance",
    place: "At the top centre of the desktop or in the Linux tray. Use Settings → Appearance → Look → Glance, View → Glance or Show Glance in the tray menu where available.",
    does: "Shows which bots work, need you, failed or just finished, outside the Seira window. Click it to see the card and answer an approval or a question without opening the window. Desktop notifications are separate.",
    releaseNotes: ["glance", "glanceWayland", "glanceSetting", "glanceMenu"],
  },
  {
    id: "github-app",
    name: "GitHub",
    place: "Apps → GitHub, then Connect; each bot's repositories are under its Apps page",
    does: "Sign in with GitHub and choose repositories, with no key to paste. Each bot gets its own repositories and a level in each: Read, Pull requests or Write. Merging and deleting branches can wait for your answer.",
    tools: GITHUB_APP_TOOL_NAMES,
    releaseNotes: ["githubNative"],
  },
  {
    id: "delete-everything",
    name: "Delete everything on this computer",
    place: "Settings → Updates & help, in the Start over card at the bottom (desktop app only)",
    does: "Moves all Seira data on this computer to the Trash, then starts again with no bots, chats or sign-ins, or quits. Seira Cloud accounts and the files bots made in Documents stay. It asks first and cannot be started by a bot.",
  },
  {
    id: "morning-deck",
    name: "Morning deck",
    place: "The Review button on the daily brief the Chief posts in chat (desktop app and browser)",
    does: "Shows the day's brief as up to five cards, one at a time. Swipe right or press the main button to act or open it, swipe left to skip, press Later to see it tomorrow. Undo stays for 30 seconds. Not on a Team Cloud.",
    releaseNotes: ["morningDeck"],
  },
  {
    id: "your-rhythm",
    name: "Your rhythm",
    place: "Settings → You and your bots → Your rhythm (Advanced or Panel, personal workspaces)",
    does: "Shows when the person is around: first and last active, busy hours, the brief time, a heat map and today's strip. Learn my rhythm turns learning off: Seira then records and uses nothing. Forget my rhythm erases it, with Undo.",
    releaseNotes: ["yourRhythm"],
  },
  {
    id: "whatsapp-app",
    name: "WhatsApp",
    place: "Apps → All apps, the WhatsApp card, then Install, then Link a number (shown only while the WhatsApp preview is on)",
    does: "Installs WhatsApp on This computer with a progress line, and shows Try again when it fails. Advanced mode adds Install from a file. Once installed, Link a number shows a QR code to scan or a code to type on the phone.",
  },
  {
    id: "whatsapp-link",
    name: "Link a WhatsApp number",
    place: "Apps → All apps, the WhatsApp card, then Link a number (shown only while the WhatsApp preview is on)",
    does: "After the phone links the number, a second step asks for its name, who handles it (One bot, A department or Several bots) and Which chats. It notes that WhatsApp may block numbers that send bulk messages.",
  },
  {
    id: "whatsapp-numbers",
    name: "WhatsApp numbers",
    place: "Apps → All apps, the WhatsApp card, then Numbers (shown only while the WhatsApp preview is on)",
    does: "Lists the linked numbers with their status. One number shows who handles it, In groups, Keep private and the daily limit. The ⋯ menu has Rename…, Link again and Remove number, which shows Undo for 10 seconds.",
    releaseNotes: ["whatsappKeepsAssignments"],
  },
  {
    id: "whatsapp-chats",
    name: "WhatsApp chats",
    place: "Apps → All apps, the WhatsApp card, then Numbers, then a number, then the Chats tab (shown only while the WhatsApp preview is on)",
    does: "Lists the chats of one number with the chips All, Waiting for you, Groups and Channels. Each row shows who handles the chat and a lock when it is private. A community is one folder. Open a chat to read its messages.",
  },
  {
    id: "whatsapp-chat-actions",
    name: "WhatsApp chat actions",
    place: "Apps → All apps, the WhatsApp card, then Numbers, then a number, then Chats, then one chat (shown only while the WhatsApp preview is on)",
    does: "After the person writes from the phone, a banner says bots stay quiet for 30 minutes, with Let bots answer now and Hand to…. Unsend removes a bot message for everyone, after a question.",
  },
];

const FILLER = new Set(["seira", "the", "and", "for", "how", "what", "where", "does", "do", "is", "are", "my", "in", "of", "to", "me", "can", "you", "about", "mean", "meant"]);

function words(text: string): string[] {
  return [...new Set(text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((word) => word.length > 1 && !FILLER.has(word)).map((word) => (word.length > 3 ? word.replace(/s$/, "") : word)))];
}

function score(feature: AppFeature, query: string, queryWords: readonly string[]): number {
  const name = feature.name.toLowerCase();
  const place = feature.place.toLowerCase();
  const does = feature.does.toLowerCase();
  const tools = (feature.tools ?? []).join(" ");
  let total = name.includes(query) || feature.id === query ? 10 : 0;
  for (const word of queryWords) {
    if (name.includes(word) || feature.id.includes(word)) total += 5;
    if (place.includes(word)) total += 3;
    if (tools.includes(word)) total += 2;
    if (does.includes(word)) total += 1;
  }
  return total;
}

/** The features that best match `query`, highest score first, at most `limit`. With no usable words it returns every
 * feature in catalog order, so a bot can read the whole list. */
export function findAppFeatures(query: string, limit = 5): AppFeature[] {
  const queryWords = words(query);
  if (!queryWords.length) return [...APP_FEATURES];
  const phrase = queryWords.join(" ");
  return APP_FEATURES.map((feature) => ({ feature, score: score(feature, phrase, queryWords) }))
    .filter((hit) => hit.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((hit) => hit.feature);
}
