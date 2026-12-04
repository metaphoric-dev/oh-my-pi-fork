/**
 * omp's credential store (`agent.db`: API keys, OAuth tokens) stays out of
 * reach of the agent's file tools. Its 0600 mode keeps other users out, not
 * this process: the tools run as the same user, so they refuse it by path.
 *
 * A target matches when the file an `open()` of it would act on is the store
 * or one of its SQLite sidecars. The target is resolved the way the kernel
 * resolves it — left to right, so a `..` after a symlink climbs out of the
 * link's target instead of the spelling. Symlinks are followed, dangling ones
 * too (a write creates their target); the deepest existing ancestor is
 * realpathed. An existing file that shares the store's identity (`dev:ino`:
 * a hard link, another mount, any spelling on a case-folding volume) matches
 * whatever it is called; a mere case-variant spelling only matches where the
 * volume provably folds case, so an unrelated `Agent.db` beside the store on
 * a case-sensitive volume stays usable.
 */
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { ToolError } from "@oh-my-pi/pi-tui/tools/tool-errors";
import { getAgentDbPath } from "@oh-my-pi/pi-utils/dirs";

/** SQLite keeps rows in the database file and, between checkpoints, in its sidecars. */
const STORE_FILE_SUFFIXES = ["", "-wal", "-shm", "-journal"];
/** Symlink hops before giving up (Linux MAXSYMLINKS). */
const MAX_SYMLINK_HOPS = 40;
/** Platforms whose filesystems usually fold case; only a backstop when no spelling proves the volume either way. */
const CASE_INSENSITIVE = process.platform === "win32" || process.platform === "darwin";

const CREDENTIAL_STORE_REFUSAL = "Refused: this path is omp's credential store; tools cannot read or change it.";

interface StoreFiles {
	/** Open targets of every store file, compared exactly. */
	keys: Set<string>;
	/** Lower-cased open targets, consulted only where the volume folds case. */
	foldedKeys: Set<string>;
	/** `dev:ino` of every store file that exists. */
	inodes: Set<string>;
	/** Resolved store paths that exist, for probing the store's volume. */
	existing: string[];
}

/** `target` with its deepest existing ancestor realpathed and the missing tail re-appended. */
async function realThroughMissing(target: string): Promise<string> {
	const tail: string[] = [];
	let current = target;
	for (;;) {
		try {
			return path.join(await fs.realpath(current), ...tail);
		} catch {
			const parent = path.dirname(current);
			if (parent === current) return target;
			tail.unshift(path.basename(current));
			current = parent;
		}
	}
}

/**
 * `target` made absolute without resolving `.` or `..`. Collapsing them
 * lexically would skip over symlinks the kernel resolves first: under a
 * `link -> /elsewhere` parent, `link/../x` opens `/x`, not the sibling `x`.
 */
function toAbsolutePreservingSegments(target: string): string {
	if (path.isAbsolute(target)) return target;
	return `${process.cwd()}${path.sep}${target}`;
}

/** The file an `open()` of `target` acts on: every symlink followed, a dangling one included. */
async function openTarget(target: string): Promise<string> {
	let current = toAbsolutePreservingSegments(target);
	for (let hop = 0; hop < MAX_SYMLINK_HOPS; hop++) {
		const located = path.join(await realThroughMissing(path.dirname(current)), path.basename(current));
		let link: string;
		try {
			link = await fs.readlink(located);
		} catch {
			return located;
		}
		// Verbatim like the input: `path.resolve` would collapse `..` in the
		// link target before the symlinks it climbs through are resolved (a
		// target `a/../x` with `a` a link opens elsewhere than the sibling).
		// The next hop realpaths the joined spelling the kernel's way.
		current = path.isAbsolute(link) ? link : `${path.dirname(located)}${path.sep}${link}`;
	}
	return current;
}

/** `dev:ino` of an existing regular file; `undefined` otherwise or when the filesystem reports no inode. */
async function fileIdentity(target: string): Promise<string | undefined> {
	try {
		const stat = await fs.stat(target, { bigint: true });
		return stat.isFile() && stat.ino !== 0n ? `${stat.dev}:${stat.ino}` : undefined;
	} catch {
		return undefined;
	}
}

/** Deepest existing ancestor of `target` (itself when it exists); `undefined` when nothing above it states. */
async function deepestExisting(target: string): Promise<string | undefined> {
	let current = target;
	for (;;) {
		try {
			await fs.lstat(current);
			return current;
		} catch {
			const parent = path.dirname(current);
			if (parent === current) return undefined;
			current = parent;
		}
	}
}

const ASCII_LETTER_RE = /[A-Za-z]/;

/** `candidate` with the first ASCII letter's case flipped; `undefined` when it holds none. */
function flipFirstLetter(candidate: string): string | undefined {
	const index = candidate.search(ASCII_LETTER_RE);
	if (index < 0) return undefined;
	const letter = candidate[index]!;
	return `${candidate.slice(0, index)}${letter === letter.toLowerCase() ? letter.toUpperCase() : letter.toLowerCase()}${candidate.slice(index + 1)}`;
}

/**
 * Whether the volume holding `target` folds case: flipping one letter still
 * names the same file. Read-only. `undefined` when no spelling proves it
 * either way (letter-free paths, vanishing files, unreadable directories).
 */
export async function volumeFoldsCase(target: string): Promise<boolean | undefined> {
	const existing = await deepestExisting(target);
	if (existing === undefined) return undefined;
	const flipped = flipFirstLetter(existing);
	if (flipped === undefined) return undefined;
	const [probe, control] = await Promise.all([
		fs.stat(existing, { bigint: true }).catch(() => undefined),
		fs.stat(flipped, { bigint: true }).catch(() => undefined),
	]);
	if (probe === undefined) return undefined;
	// A folded volume must resolve the flipped spelling to the same file, so a
	// miss — or a hit on a different file — proves a case-sensitive volume.
	if (control === undefined) return false;
	return probe.dev === control.dev && probe.ino === control.ino;
}

/** The process's credential store and, when it differs, the one under the session's `agentDir`. */
async function storeFiles(agentDir: string | undefined): Promise<StoreFiles> {
	const databases = new Set([getAgentDbPath()]);
	if (agentDir !== undefined) databases.add(getAgentDbPath(agentDir));
	const keys = new Set<string>();
	const foldedKeys = new Set<string>();
	const inodes = new Set<string>();
	const existing: string[] = [];
	for (const database of databases) {
		// SQLite names sidecars after the path it opened and after the real file a symlink names.
		const realDatabase = await openTarget(database);
		for (const suffix of STORE_FILE_SUFFIXES) {
			for (const file of new Set([`${database}${suffix}`, `${realDatabase}${suffix}`])) {
				const target = await openTarget(file);
				keys.add(target);
				foldedKeys.add(target.toLowerCase());
				const identity = await fileIdentity(target);
				if (identity !== undefined) {
					inodes.add(identity);
					existing.push(target);
				}
			}
		}
	}
	return { keys, foldedKeys, inodes, existing };
}

/**
 * True when the volume holding `destination` provably does not fold case: the
 * destination's own spellings first, then the store's. With proof neither way,
 * keep the historical platform heuristic instead of silently opening a path
 * that may be the store under another spelling.
 */
async function volumeProvenSensitive(destination: string, store: StoreFiles): Promise<boolean> {
	const folds = await volumeFoldsCase(destination);
	if (folds !== undefined) return !folds;
	for (const existing of store.existing) {
		const storeFolds = await volumeFoldsCase(existing);
		if (storeFolds !== undefined) return !storeFolds;
	}
	return !CASE_INSENSITIVE;
}

/**
 * Throw the model-facing refusal when `target` reaches omp's credential store.
 * The refusal echoes neither the resolved path nor anything stored inside it.
 *
 * @param target Host path a tool is about to read, search, or write; resolved against the process cwd when relative.
 * @param agentDir The session's agent directory, whose store is refused besides the process default.
 */
export async function assertNotCredentialStore(target: string, agentDir?: string): Promise<void> {
	const store = await storeFiles(agentDir);
	const destination = await openTarget(target);
	// Identity first: the same file under any spelling — hard link, bind
	// mount, case-variant on a folding volume — is the store however it is named.
	const identity = await fileIdentity(destination);
	if (identity !== undefined && store.inodes.has(identity)) throw new ToolError(CREDENTIAL_STORE_REFUSAL);
	if (store.keys.has(destination)) throw new ToolError(CREDENTIAL_STORE_REFUSAL);
	// A case-variant spelling only names the store where the volume folds
	// case; elsewhere the sibling beside the store is an unrelated file.
	if (store.foldedKeys.has(destination.toLowerCase()) && !(await volumeProvenSensitive(destination, store))) {
		throw new ToolError(CREDENTIAL_STORE_REFUSAL);
	}
}
