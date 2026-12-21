import { afterEach, beforeEach, expect, it } from "bun:test";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import { releaseShellSessions } from "@oh-my-pi/pi-coding-agent/exec/bash-executor";
import { BashTool } from "@oh-my-pi/pi-coding-agent/tools/bash";
import { cleanupTempDirs, commitFiles, git, initRepo, tempDir } from "../helpers/tcodingagen38";
import { toolSession } from "../helpers/ucodingagen7";

let cwd: string;

beforeEach(async () => {
	cwd = await tempDir();
});

afterEach(async () => {
	releaseShellSessions(cwd);
	await cleanupTempDirs();
});

function bash(clone = true): BashTool {
	return new BashTool(
		toolSession(cwd, {
			getSessionId: () => cwd,
			settings: Settings.isolated({
				"bash.direnv": "off",
				"bashInterceptor.enabled": false,
				"worktree.clone": clone,
			}),
		}),
	);
}

it("registers a worktree only in the repository exported earlier in the command", async () => {
	const selected = path.join(cwd, "selected");
	await initRepo(cwd);
	await commitFiles(cwd, { source: "cwd" });
	await fs.mkdir(selected);
	await initRepo(selected);
	await commitFiles(selected, { source: "selected" });
	const result = await bash().execute("redirect", {
		command: 'export GIT_DIR="$PWD/selected/.git" && git worktree add -b topic linked',
	});
	expect(result.isError).toBeUndefined();
	expect(await git(selected, ["worktree", "list", "--porcelain"])).toContain("branch refs/heads/topic");
	expect(await git(cwd, ["worktree", "list", "--porcelain"])).not.toContain("branch refs/heads/topic");
	expect(await Bun.file(path.join(cwd, "linked", "source")).text()).toBe("selected");
});

it("does not claim a clone for a short-circuited add", async () => {
	const result = await bash().execute("skip", { command: "true || git worktree add skipped" });
	expect(result.isError).toBeUndefined();
	expect(result.content).not.toContainEqual(expect.objectContaining({ text: expect.stringContaining("CoW clone") }));
});

it("does not claim a clone when git rejects the target", async () => {
	await initRepo(cwd);
	const result = await bash().execute("fail", { command: "git worktree add linked missing-ref" });
	expect(result.isError).toBe(true);
	expect(result.content).not.toContainEqual(expect.objectContaining({ text: expect.stringContaining("CoW clone") }));
});

it("reports no clone for a plain checkout from a bare repository", async () => {
	const source = path.join(cwd, "source");
	await fs.mkdir(source);
	await initRepo(source);
	await commitFiles(source, { source: "tracked" });
	await git(cwd, ["clone", "--bare", "source", "bare.git"]);
	const result = await bash().execute("bare", { command: "git -C bare.git worktree add ../linked" });
	expect(result.isError).toBeUndefined();
	expect(await Bun.file(path.join(cwd, "linked", "source")).text()).toBe("tracked");
	expect(result.content).not.toContainEqual(expect.objectContaining({ text: expect.stringContaining("CoW clone") }));
});

it.skipIf(process.platform !== "darwin")(
	"worktree.clone controls ignored cache carryover after expansion",
	async () => {
		await initRepo(cwd);
		await commitFiles(cwd, { ".gitignore": "cache/\n" });
		await Bun.write(path.join(cwd, "cache/blob"), "warm");
		for (const clone of [true, false]) {
			const dest = clone ? "warm" : "plain";
			const result = await bash(clone).execute(dest, { command: `dest=${dest} && git worktree add "$dest"` });
			expect(result.isError).toBeUndefined();
			expect(await Bun.file(path.join(cwd, dest, "cache/blob")).exists()).toBe(clone);
		}
	},
);
