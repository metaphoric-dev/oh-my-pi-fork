import * as fs from "node:fs";
import * as path from "node:path";
import { parseArchivePathCandidates } from "@oh-my-pi/pi-utils/ar";
import { InternalUrlRouter } from "../internal-urls/router";
import { recoverConflictUriPrefix } from "./conflict-detect";
import { splitPathAndSel } from "./details/read";
import { unwrapHashlineHeaderPath } from "./hashline-header-path";
import { resolveToCwd, specialFileKind } from "./path-utils";
import { isSqliteFileSync, parseSqlitePathCandidates } from "./sqlite-reader";
import { ToolError } from "./tool-errors";
import { isPlainWriteContent } from "./write-content";

const URI_LIKE_WRITE_PATH_RE = /^([a-z][a-z0-9+.-]*):\/{1,2}(.*)$/i;
/** Reject an unknown `scheme://` target (issue #6123) instead of creating a literal file by that name. */
export function assertWriteTargetAddressable(target: string, router: InternalUrlRouter): void {
	const trimmed = target.trim();
	if (path.win32.isAbsolute(trimmed) || router.canHandle(trimmed)) return;
	const uriLike = trimmed.match(URI_LIKE_WRITE_PATH_RE);
	if (!uriLike) return;
	const scheme = uriLike[1]!.toLowerCase();
	const suggestion = router.spec(scheme) ? ` Did you mean '${scheme}://${uriLike[2]}'?` : "";
	throw new ToolError(
		`Unknown URI-like write target '${trimmed}'.${suggestion} Prefix the path with './' to write it as a filesystem path.`,
	);
}

export function assertRegularWriteTarget(target: string, stat: fs.Stats): void {
	const kind = specialFileKind(stat);
	if (kind) throw new ToolError(`Cannot write '${target}': it is a ${kind}, not a regular file or directory.`);
}

export function normalizeWriteTarget(rawPath: string, router: InternalUrlRouter) {
	return recoverConflictUriPrefix(router.peelWriteSelector(unwrapHashlineHeaderPath(rawPath), "write"));
}

export function selectorListLength(target: string): number {
	const segments = target.split(";").map(segment => segment.trim());
	const selectorList =
		segments.length > 1 && segments.every(s => s.length > 0 && splitPathAndSel(s).sel !== undefined);
	return selectorList ? segments.length : 0;
}

export function archiveWriteCandidates(target: string) {
	return parseArchivePathCandidates(target).filter(candidate => candidate.archivePath !== target);
}

export function sqliteWriteCandidates(target: string) {
	return parseSqlitePathCandidates(target).filter(candidate => candidate.sqlitePath !== target);
}

export function parseSqliteWriteTarget(subPath: string, queryString: string): { table: string; key?: string } {
	if (queryString.trim().length > 0) throw new ToolError("SQLite write paths do not support query parameters");
	const normalized = subPath.replace(/^:+/, "").trim();
	const separatorIndex = normalized.indexOf(":");
	const table = separatorIndex === -1 ? normalized : normalized.slice(0, separatorIndex);
	const key = separatorIndex === -1 ? undefined : normalized.slice(separatorIndex + 1);
	if (!table) throw new ToolError("SQLite write path must target a table");
	if (key?.length === 0) throw new ToolError("SQLite row writes require a non-empty row key");
	return { table, key };
}

/** A live editor can navigate a literal write, never a member or row expression. */
export function literalWriteLocation(rawPath: string, content: string, cwd?: string): string | undefined {
	try {
		const router = InternalUrlRouter.instance();
		const target = normalizeWriteTarget(rawPath, router).path;
		assertWriteTargetAddressable(target, router);
		if (!target || router.canHandle(target.trim()) || archiveWriteCandidates(target).length) return undefined;
		const candidates = sqliteWriteCandidates(target);
		let literalFallback = false;
		for (const { sqlitePath, subPath, queryString } of candidates) {
			parseSqliteWriteTarget(subPath, queryString);
			const container = cwd ? resolveToCwd(sqlitePath, cwd) : sqlitePath;
			const stat = fs.statSync(container, { throwIfNoEntry: false });
			if (!stat || stat.isDirectory()) continue;
			if (!stat.isFile() || isSqliteFileSync(container)) return undefined;
			literalFallback = true;
		}
		if (candidates.length && !literalFallback) return undefined;

		const resolved = cwd ? resolveToCwd(target, cwd) : target;
		const stat = fs.statSync(resolved, { throwIfNoEntry: false });
		if (stat) return stat.isFile() ? resolved : undefined;
		// Without session snapshot evidence, omit selectors whose content might strip to empty.
		if (selectorListLength(target) || (splitPathAndSel(target).sel !== undefined && !isPlainWriteContent(content)))
			return undefined;
		return resolved;
	} catch {
		return undefined;
	}
}
