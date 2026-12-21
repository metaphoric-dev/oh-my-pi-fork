// A Python project's `.venv` is active for its language servers, so they resolve the
// project's installed packages instead of whichever interpreter is first on PATH.
import { afterEach, beforeEach, expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { activateVenv } from "@oh-my-pi/pi-coding-agent/eval/py/runtime";
import { getOrCreateClient, sendRequest, shutdownAll } from "@oh-my-pi/pi-coding-agent/lsp/client";
import { configCache, getConfig } from "@oh-my-pi/pi-coding-agent/lsp/config";
import { TempDir } from "@oh-my-pi/pi-utils";

const FIXTURE = path.join(import.meta.dir, "..", "fixtures", "fake-lsp-server.ts");
const SERVER = "fake-python-lsp";

let dir: TempDir;
let cwd: string;

beforeEach(async () => {
	dir = await TempDir.create("omp-lsp-python-venv-");
	cwd = await fs.realpath(dir.path());
	await Bun.write(
		path.join(cwd, ".omp", "lsp.json"),
		JSON.stringify({
			servers: {
				[SERVER]: {
					command: process.execPath,
					args: ["run", FIXTURE],
					fileTypes: [".py"],
					rootMarkers: ["pyproject.toml"],
				},
			},
		}),
	);
	await Bun.write(path.join(cwd, "pyproject.toml"), "");
	await Bun.write(path.join(cwd, ".venv", "pyvenv.cfg"), "home = /usr/bin\n");
});

afterEach(async () => {
	await shutdownAll();
	configCache.delete(cwd);
	await dir.remove();
});

test("starts servers with the project's .venv activated", async () => {
	const client = await getOrCreateClient(getConfig(cwd).servers[SERVER]!, cwd);
	const state = await sendRequest(client, "test/state", {});
	const env = state && typeof state === "object" && "env" in state ? state.env : undefined;

	const venv = path.join(cwd, ".venv");
	expect(env).toMatchObject({ VIRTUAL_ENV: venv });
	const PATH = env && typeof env === "object" && "PATH" in env ? env.PATH : undefined;
	expect(String(PATH).split(path.delimiter)[0]).toBe(
		path.join(venv, process.platform === "win32" ? "Scripts" : "bin"),
	);
});

test("Windows servers inherit one Path with the project Scripts first, even with competing spellings", () => {
	const venv = "C:\\project\\.venv";
	const env: Record<string, string> = { Path: "C:\\Python;C:\\Windows", PATH: "C:\\stale", SystemRoot: "C:\\Windows" };
	const overlay = activateVenv(env, venv, undefined, "win32");
	const expected = { VIRTUAL_ENV: venv, Path: "C:\\project\\.venv\\Scripts;C:\\Python;C:\\Windows" };
	expect(env).toEqual({ ...expected, SystemRoot: "C:\\Windows" });
	expect(overlay).toEqual(expected);
});

test("POSIX servers keep unrelated Path variables and avoid an empty search entry without PATH", () => {
	const env: Record<string, string> = { Path: "unrelated" };
	activateVenv(env, "/project/venv", undefined, "linux");
	expect(env).toEqual({ Path: "unrelated", VIRTUAL_ENV: "/project/venv", PATH: "/project/venv/bin" });
});
