// Just enough of the `obsidian` module to run the sync engine in Node, for the integration tests.
export class TAbstractFile {
	path = "";
	name = "";
	parent: TFolder | null = null;
}
export class TFolder extends TAbstractFile {}
export class TFile extends TAbstractFile {
	basename = "";
	extension = "md";
	stat = { mtime: 0, ctime: 0, size: 0 };
}
export class App {}
export class Notice {
	constructor(_message: string) {}
}

export const Platform = { isDesktopApp: true, isMobile: false };

export function normalizePath(p: string): string {
	return p.replace(/\\/g, "/").replace(/\/+/g, "/").replace(/^\/|\/$/g, "");
}

export interface RequestUrlParam {
	url: string;
	method?: string;
	headers?: Record<string, string>;
	contentType?: string;
	body?: string;
	throw?: boolean;
}

export async function requestUrl(req: RequestUrlParam) {
	const res = await fetch(req.url, {
		method: req.method ?? "GET",
		headers: { ...req.headers, ...(req.contentType ? { "Content-Type": req.contentType } : {}) },
		body: req.body,
	});
	const text = await res.text();
	return { status: res.status, text, get json() { return JSON.parse(text); } };
}
