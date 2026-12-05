/** What the status bar shows. No Obsidian imports, so tests can run it. */
import { t, tCount, tCountEn, tEn } from "./i18n";
import type { SyncSummary } from "./sync/engine";

/**
 * "text": the time of the last sync, as before.
 * "compact": a task icon and the letter G, and a number when something needs attention.
 * "icon": a small icon alone, and a number when something needs attention.
 */
export type StatusStyle = "text" | "compact" | "icon";

export type StatusKind = "syncing" | "sign-in-ended" | "signed-out" | "error" | "paused" | "idle";

export interface StatusInput {
	now: number;
	signedIn: boolean;
	signInEnded: boolean;
	syncing: boolean;
	autoSync: boolean;
	/** Epoch ms of this device's last sync, 0 for never. */
	lastSync: number;
	/** Epoch ms of the next automatic sync, 0 if none is scheduled. */
	nextAutoSync: number;
	lastRun: SyncSummary | null;
	/** Why the last sync failed outright (for example no network), or null. */
	lastFailure: string | null;
	pendingDecisions: number;
	/** Text to show while syncing, if the caller has one. */
	busyText?: string;
}

export interface StatusView {
	kind: StatusKind;
	/** A Lucide icon name that Obsidian ships. */
	icon: string;
	tone: "normal" | "muted" | "warn" | "error";
	spin: boolean;
	/** The visible text. Empty for the icon style when nothing needs attention. */
	text: string;
	/** Things that need attention: errors from the last sync, and pending decisions. */
	attention: number;
	/** Several lines, for the tooltip and for the top of the menu on mobile. */
	lines: string[];
}

export const defaultClock = (time: number) => new Date(time).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

export function minutesLabel(ms: number): string {
	const min = Math.round(ms / 60_000);
	if (min < 1) return t("status.lessThanAMinute");
	if (min < 60) return tCount("status.minutes", min);
	return tCount("status.hours", Math.round(min / 60));
}

/** One line for what a sync changed, or "" if it changed nothing. `en` forces English, for the automation API. */
export function changesLine(s: SyncSummary, en = false): string {
	const n = en ? tEn : t;
	const parts: string[] = [];
	if (s.createdLocal) parts.push(n("status.changes.imported", { count: s.createdLocal }));
	if (s.createdRemote) parts.push(n("status.changes.exported", { count: s.createdRemote }));
	if (s.pulled) parts.push(n("status.changes.pulled", { count: s.pulled }));
	if (s.pushed) parts.push(n("status.changes.pushed", { count: s.pushed }));
	if (s.deletedLocal) parts.push(n("status.changes.deletedLocal", { count: s.deletedLocal }));
	if (s.deletedRemote) parts.push(n("status.changes.deletedRemote", { count: s.deletedRemote }));
	if (s.completedRemote) parts.push(n("status.changes.completedRemote", { count: s.completedRemote }));
	return parts.join(", ");
}

/** The sync notice. `en` forces English, for the automation API. */
export function describeSummary(s: SyncSummary, en = false): string {
	const n = en ? tEn : t;
	return n("status.summary", { text: changesLine(s, en) || n("status.summary.none") });
}

export function statusView(i: StatusInput, style: StatusStyle = "text", clock: (time: number) => string = defaultClock): StatusView {
	const errors = i.lastRun?.errors.length ?? 0;
	const attention = errors + i.pendingDecisions;
	const kind: StatusKind = i.syncing ? "syncing"
		: i.signInEnded ? "sign-in-ended"
		: !i.signedIn ? "signed-out"
		: i.lastFailure || errors ? "error"
		: !i.autoSync ? "paused"
		: "idle";

	const look: Record<StatusKind, Pick<StatusView, "icon" | "tone" | "spin">> = {
		syncing: { icon: "refresh-cw", tone: "normal", spin: true },
		"sign-in-ended": { icon: "alert-triangle", tone: "error", spin: false },
		"signed-out": { icon: "log-in", tone: "warn", spin: false },
		error: { icon: "alert-triangle", tone: "warn", spin: false },
		paused: { icon: "pause", tone: "muted", spin: false },
		// A task icon when idle, so it reads as a tasks plugin. In Compact the letter G next to it says "Google".
		idle: { icon: "check-square", tone: i.pendingDecisions ? "warn" : "normal", spin: false },
	};

	const base = kind === "syncing" ? i.busyText ?? t("status.bar.syncing")
		: kind === "sign-in-ended" ? t("status.bar.signInNeeded")
		: kind === "signed-out" ? t("status.bar.notSignedIn")
		: i.lastSync ? clock(i.lastSync) : t("status.bar.never");
	const suffix = [
		errors ? tCount("status.bar.errors", errors) : "",
		i.pendingDecisions ? t("status.bar.toDecide", { count: i.pendingDecisions }) : "",
		kind === "paused" ? t("status.bar.paused") : "",
	].filter(Boolean);
	const text = style === "text" ? t("status.bar.text", { text: [base, ...suffix].join(" · ") })
		: style === "compact" ? (attention ? `G ${attention}` : "G")
		: attention ? String(attention) : "";

	const lines: string[] = [];
	lines.push({
		syncing: t("status.line.syncing"),
		"sign-in-ended": t("status.line.signInEnded"),
		"signed-out": t("status.line.signedOut"),
		error: i.lastFailure ? t("status.line.failed", { error: i.lastFailure }) : tCount("status.line.errors", errors),
		paused: t("status.line.paused"),
		idle: i.lastSync ? t("status.line.upToDate") : t("status.line.notSynced"),
	}[kind]);
	if (i.lastSync) lines.push(t("status.line.lastSync", { time: clock(i.lastSync), ago: minutesLabel(i.now - i.lastSync) }));
	const changed = i.lastRun ? changesLine(i.lastRun) : "";
	if (changed) lines.push(t("status.line.changed", { changes: changed }));
	if (kind === "idle" || kind === "error") {
		if (i.autoSync && i.nextAutoSync) lines.push(i.nextAutoSync > i.now ? t("status.line.nextIn", { time: minutesLabel(i.nextAutoSync - i.now) }) : t("status.line.nextDue"));
	}
	if (i.pendingDecisions) lines.push(tCount("status.line.decisions", i.pendingDecisions));
	return { kind, ...look[kind], text, attention, lines };
}
