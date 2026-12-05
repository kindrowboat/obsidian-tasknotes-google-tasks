import { requestUrl, RequestUrlParam } from "obsidian";
import { retryDelayMs, shouldRetry } from "./throttle";

/** Minimal Google Tasks REST v1 client. See https://developers.google.com/workspace/tasks/reference/rest */

const BASE = "https://tasks.googleapis.com/tasks/v1";

export interface GoogleTaskList {
	id: string;
	title: string;
	updated: string;
}

export interface GoogleTask {
	id: string;
	title?: string;
	notes?: string;
	status: "needsAction" | "completed";
	/** RFC 3339, date part only is meaningful. */
	due?: string;
	completed?: string;
	updated: string;
	parent?: string;
	/** Sort key among siblings; compare as strings. */
	position?: string;
	deleted?: boolean;
	hidden?: boolean;
	etag?: string;
	/** Set by Google when the task was created from another app, e.g. Gmail's "Add to Tasks". Read-only. */
	links?: { description?: string; link?: string; type?: string }[];
}

export type TaskWrite = Partial<Pick<GoogleTask, "title" | "notes" | "status">> & {
	due?: string | null;
	completed?: string | null;
};

export class GoogleApiError extends Error {
	constructor(public status: number, message: string) {
		super(message);
	}
}

export class TasksApi {
	private lastCall = 0;

	/** `pauseMs` is the least time between two requests (0 for none). */
	constructor(private getAccessToken: () => Promise<string>, private pauseMs: () => number = () => 0) {}

	private async wait(ms: number) {
		if (ms > 0) await new Promise((r) => window.setTimeout(r, ms));
	}

	private async call<T>(method: string, path: string, query?: Record<string, string>, body?: unknown): Promise<T> {
		const qs = query ? "?" + new URLSearchParams(query).toString() : "";
		const req: RequestUrlParam = {
			url: `${BASE}${path}${qs}`,
			method,
			headers: { Authorization: `Bearer ${await this.getAccessToken()}` },
			throw: false,
		};
		if (body !== undefined) {
			req.contentType = "application/json";
			req.body = JSON.stringify(body);
		}
		let res = await this.send(req);
		for (let attempt = 0; shouldRetry(res.status, method, attempt); attempt++) {
			const header = Object.entries(res.headers ?? {}).find(([k]) => k.toLowerCase() === "retry-after")?.[1];
			await this.wait(retryDelayMs(attempt, header));
			res = await this.send(req);
		}
		if (res.status >= 400) {
			let msg = res.text;
			try {
				msg = (res.json as { error?: { message?: string } })?.error?.message ?? msg;
			} catch {
				/* not JSON */
			}
			throw new GoogleApiError(res.status, `Google Tasks ${method} ${path} failed (${res.status}): ${msg}`);
		}
		if (res.status === 204 || !res.text) return undefined as T;
		return res.json as T;
	}

	/** One request, no sooner than the pause after the last one. */
	private async send(req: RequestUrlParam) {
		const gap = this.lastCall + Math.max(0, Number(this.pauseMs()) || 0) - Date.now();
		await this.wait(gap);
		try {
			return await requestUrl(req);
		} finally {
			this.lastCall = Date.now();
		}
	}

	async listTaskLists(): Promise<GoogleTaskList[]> {
		const out: GoogleTaskList[] = [];
		let pageToken: string | undefined;
		do {
			const q: Record<string, string> = { maxResults: "100" };
			if (pageToken) q.pageToken = pageToken;
			const page = await this.call<{ items?: GoogleTaskList[]; nextPageToken?: string }>("GET", "/users/@me/lists", q);
			out.push(...(page.items ?? []));
			pageToken = page.nextPageToken;
		} while (pageToken);
		return out;
	}

	async createTaskList(title: string): Promise<GoogleTaskList> {
		return this.call("POST", "/users/@me/lists", undefined, { title });
	}

	/** All tasks in a list, including completed, hidden (cleared) and deleted ones. */
	async listTasks(listId: string, updatedMin?: string): Promise<GoogleTask[]> {
		const out: GoogleTask[] = [];
		let pageToken: string | undefined;
		do {
			const q: Record<string, string> = {
				maxResults: "100",
				showCompleted: "true",
				showHidden: "true",
				showDeleted: "true",
			};
			if (updatedMin) q.updatedMin = updatedMin;
			if (pageToken) q.pageToken = pageToken;
			const page = await this.call<{ items?: GoogleTask[]; nextPageToken?: string }>(
				"GET", `/lists/${encodeURIComponent(listId)}/tasks`, q);
			out.push(...(page.items ?? []));
			pageToken = page.nextPageToken;
		} while (pageToken);
		return out;
	}

	async insertTask(listId: string, task: TaskWrite): Promise<GoogleTask> {
		return this.call("POST", `/lists/${encodeURIComponent(listId)}/tasks`, undefined, task);
	}

	async patchTask(listId: string, taskId: string, task: TaskWrite): Promise<GoogleTask> {
		return this.call("PATCH", `/lists/${encodeURIComponent(listId)}/tasks/${encodeURIComponent(taskId)}`, undefined, task);
	}

	/** Reorder a task among its siblings: right after `previous`, or first if null. `parent` must be its current parent, or the move would un-nest it. */
	async reorderTask(listId: string, taskId: string, previous: string | null, parent: string | undefined): Promise<GoogleTask> {
		return this.call("POST", `/lists/${encodeURIComponent(listId)}/tasks/${encodeURIComponent(taskId)}/move`, {
			...(previous ? { previous } : {}),
			...(parent ? { parent } : {}),
		});
	}

	async deleteTask(listId: string, taskId: string): Promise<void> {
		await this.call("DELETE", `/lists/${encodeURIComponent(listId)}/tasks/${encodeURIComponent(taskId)}`);
	}

	/** Make a subtask a top-level task in the same list (a move with no `parent`). */
	async moveToTopLevel(listId: string, taskId: string): Promise<GoogleTask> {
		return this.call("POST", `/lists/${encodeURIComponent(listId)}/tasks/${encodeURIComponent(taskId)}/move`);
	}

	/** Make a task a subtask of `parentId`, which must be a top-level task in the same list. */
	async setParent(listId: string, taskId: string, parentId: string): Promise<GoogleTask> {
		return this.call("POST", `/lists/${encodeURIComponent(listId)}/tasks/${encodeURIComponent(taskId)}/move`, { parent: parentId });
	}

	/**
	 * Move a task to another list. The task keeps its ID, and Google keeps
	 * everything about it, including fields this plugin doesn't track such
	 * as `links`. A parent's subtasks move with it.
	 *
	 * Google rejects some cross-list moves (per its docs, recurring tasks)
	 * with a 4xx. Those can't have subtasks. When that happens this falls back to
	 * insert + delete: a new task, built only from `current`, replaces the
	 * old one under a new ID. That fallback is lossy — `recreated` tells the
	 * caller so it can warn that `links` did not survive.
	 */
	async moveTask(
		fromListId: string,
		taskId: string,
		toListId: string,
		current: TaskWrite,
	): Promise<{ task: GoogleTask; recreated: boolean }> {
		try {
			const task = await this.call<GoogleTask>(
				"POST",
				`/lists/${encodeURIComponent(fromListId)}/tasks/${encodeURIComponent(taskId)}/move`,
				{ destinationTasklist: toListId },
			);
			return { task, recreated: false };
		} catch (e) {
			if (!(e instanceof GoogleApiError) || e.status >= 500) throw e;
			const created = await this.insertTask(toListId, current);
			await this.deleteTask(fromListId, taskId);
			return { task: created, recreated: true };
		}
	}
}
