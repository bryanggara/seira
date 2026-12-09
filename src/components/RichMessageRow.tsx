import { AppWindow, Crosshair } from "lucide-react";
import type { Message } from "@/state/store";
import { t } from "@/lib/i18n";
import { AppMessage } from "./app/AppMessage";
import { BugReportNote } from "./BugReportNote";
import { BugOfferLine } from "./BugOffer";
import { BurstCard } from "./BurstCard";
import { GoalRunRow } from "./GoalRunCard";
import { HelperKeySuggestion } from "./HelperKeySuggestion";
import { MessageBoundary } from "./MessageBoundary";
import { TaskSuggestionsCard } from "./TaskSuggestionsCard";
import { FromTodoLabel } from "./todo/FromTodoLabel";
import { TodoBatchCard } from "./todo/TodoBatchCard";
import { SettingsCard } from "./SettingsCard";
import { ThemeCard } from "./ThemeCard";
import { UiPlaceCard } from "./UiPlaceCard";
import { WhiteboardCard } from "./whiteboard/WhiteboardCard";
import { WidgetMessage } from "./widget/WidgetMessage";

export function richRowKind(message: Message): Message["kind"] {
  // Seira's follow-up is text the model reads, drawn under its intro's card row (OptionsCardRow).
  if (message.helperFollowup) return "options";
  if (message.setupSuggestion || message.taskSuggestions || message.todoBatch || message.settingsCard || message.uiPlace || message.themeCard || message.whiteboardCard || (message.kind === "goal.run" && message.goalRun) || (message.kind === "burst" && message.burst)) return "widget";
  if (message.kind === "widget" && !message.widget) return "text";
  if (message.kind === "app" && !message.app) return "text";
  return message.kind;
}

/** `room`: shown to everyone in a room, view-only. */
export function RichMessageRow({ botId, botName, threadId, message, room }: { botId: string; botName: string; threadId?: string; message: Message; room?: boolean }) {
  return (
    <MessageBoundary fallbackText={message.text ?? ""}>
      {message.todoBatch
        ? <TodoBatchCard message={message} />
        : message.settingsCard
        ? <SettingsCard message={message} />
        : message.uiPlace
        ? <UiPlaceCard message={message} />
        : message.themeCard
        ? <ThemeCard botId={botId} threadId={threadId} message={message} viewOnly={room} />
        : message.whiteboardCard
        ? <WhiteboardCard threadId={threadId} message={message} viewOnly={room} />
        : message.setupSuggestion
        ? <HelperKeySuggestion threadId={threadId} message={message} />
        : message.taskSuggestions
        ? <TaskSuggestionsCard botId={botId} threadId={threadId} message={message} viewOnly={room} />
        : message.kind === "burst" && message.burst
          ? <div className="flex justify-start"><BurstCard card={message.burst} /></div>
        : message.kind === "goal.run"
          ? <GoalRunRow botId={botId} threadId={threadId} message={message} />
          : message.kind === "app"
            ? <AppMessage botId={botId} botName={botName} threadId={threadId} message={message} room={room} />
            : <WidgetMessage botId={botId} threadId={threadId} message={message} viewOnly={room} />}
    </MessageBoundary>
  );
}

/** A page, an app or a widget a room member showed: the same row as in its own chat, view-only. */
export function RoomRichRow({ message, from, threadId }: { message: Message; from: NonNullable<Message["from"]>; threadId: string }) {
  return (
    <div className="flex justify-start">
      <RichMessageRow botId={from.botId} botName={from.name} threadId={threadId} message={message} room />
    </div>
  );
}

export function UserLineNote({ message }: { message: Message }) {
  // A bug report a bot wrote for this message: the line handles the @devs report's status too.
  if (message.bugOffer) return <BugOfferLine message={message} />;
  // A @devs message: its report's status ("Got it, we're looking", then "Fixed in 0.1.x").
  if (message.bugReport) return <BugReportNote report={message.bugReport} />;
  if (message.pointed?.length) {
    const label = t("chat.preview.pointedAt", { parts: message.pointed.map((part) => part.label).join(", ") });
    return (
      <span data-pointed-note className="mt-1 flex min-w-0 items-center gap-1 text-[11px] text-ink-tertiary" title={label}>
        <Crosshair aria-hidden="true" size={11} className="shrink-0" />
        <bdi dir="auto" className="min-w-0 truncate">{label}</bdi>
      </span>
    );
  }
  if (message.fromApp?.title) {
    const label = t("app.sentFrom", { title: message.fromApp.title });
    return (
      <span data-sent-from-app={message.fromApp.messageId} className="mt-1 flex items-center gap-1 text-[11px] text-ink-tertiary" title={label}>
        <AppWindow aria-hidden="true" size={11} className="shrink-0" />
        <bdi dir="auto" className="min-w-0 truncate">{label}</bdi>
      </span>
    );
  }
  if (message.fromTodo) return <FromTodoLabel todoId={message.fromTodo} />;
  if (message.via === "api") return <span data-via-bot-api className="mt-1 text-[11px] text-ink-tertiary" title={t("chat.viaBotApi")}>{t("chat.viaBotApi")}</span>;
  if (message.via !== "call") return null;
  return <span className="mt-1 text-[11px] text-ink-tertiary" title={t("chat.viaCall")}>{t("chat.viaCall")}</span>;
}
