/**
 * Interactive startup binds startup-safe extensions after the composer accepts input (`deferredExtensionPaths`) and
 * gates the first request on them. Pins which sources may defer, and that a deferred source ends up as live as an
 * eagerly loaded one.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import { createMockModel } from "@oh-my-pi/pi-ai/providers/mock";
import { cfgDisabledExtensionList } from "@oh-my-pi/pi-coding-agent/extensibility/settings";
import { Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import { loadExtensions } from "@oh-my-pi/pi-coding-agent/extensibility/extensions";
import {
	partitionStartupExtensions,
	recordStartupVerdicts,
} from "@oh-my-pi/pi-coding-agent/extensibility/extensions/startup-deferral";
import { AgentStorage } from "@oh-my-pi/pi-coding-agent/session/agent-storage";
import { EventBus } from "@oh-my-pi/pi-coding-agent/utils/event-bus";
import { LeanSessionKit } from "./helpers/sdk-lean-session";
import { waitFor } from "./helpers/t-coding-agen-34";

const logSessionStart = (logPath: string, label: string) =>
	`pi.on("session_start", () => { require("node:fs").appendFileSync(${JSON.stringify(logPath)}, "${label}\\n"); });`;
const DEFERRED_TOOL_EXTENSION = (logPath: string) => `
	pi.registerTool({
		name: "deferred_probe",
		label: "Deferred probe",
		description: "Registered by a startup-deferred extension.",
		parameters: pi.typebox.Type.Object({}),
		execute: async () => ({ content: [{ type: "text", text: "ok" }], details: {} }),
	});
	${logSessionStart(logPath, "deferred")}`;

describe("startup-deferred extensions", () => {
	let kit: LeanSessionKit;
	/** Writes an extension whose factory body is `body` (with `pi` in scope); returns its path. */
	const extension = (name: string, body: string) => {
		const file = kit.dir.join(name);
		fs.writeFileSync(file, `export default function(pi) { ${body} }`);
		return file;
	};

	beforeEach(() => {
		kit = new LeanSessionKit("omp-deferred-ext-");
	});
	afterEach(async () => {
		AgentStorage.close();
		await kit[Symbol.asyncDispose]();
	});

	it("defers only sources whose recorded verdict matches their current file", async () => {
		const storage = await AgentStorage.open(kit.dir.join("agent.db"));
		const toolOnly = extension("tool-only.ts", DEFERRED_TOOL_EXTENSION(kit.dir.join("unused.log")));
		const withShortcut = extension("with-shortcut.ts", `pi.registerShortcut("ctrl+shift+y", { handler: () => {} });`);
		// The first frame replays the transcript with message and reply renderers, and link schemes reach the
		// markdown renderer at UI init: each alone keeps an extension eager.
		const drawing = [
			extension("link-scheme.ts", `pi.registerLinkScheme("demo-link");`),
			extension("message-renderer.ts", `pi.registerMessageRenderer("demo-message", () => undefined);`),
			extension("text-renderer.ts", `pi.registerAssistantTextRenderer(() => undefined);`),
			extension("thinking-renderer.ts", `pi.registerAssistantThinkingRenderer(() => undefined);`),
		];
		// A resumed session's list goes to the selected todo backend as soon as the session starts.
		const todoBackend = extension("todo-backend.ts", `pi.registerTodoBackend({ id: "demo", replace() {} });`);
		const neverLoaded = extension("never-loaded.ts", "");

		const loaded = await loadExtensions([toolOnly, withShortcut, ...drawing, todoBackend], kit.dir.path());
		expect(loaded.errors).toEqual([]);
		await recordStartupVerdicts(storage, loaded.extensions);

		const paths = [toolOnly, withShortcut, ...drawing, todoBackend, neverLoaded];
		const partition = (todoBackendId: string) =>
			partitionStartupExtensions(storage, paths, kit.dir.path(), todoBackendId);
		expect(await partition("native")).toEqual({
			eager: [withShortcut, ...drawing, neverLoaded],
			deferred: [toolOnly, todoBackend],
		});
		expect(await partition("demo")).toEqual({
			eager: [withShortcut, ...drawing, todoBackend, neverLoaded],
			deferred: [toolOnly],
		});

		// An edited source may now register something startup needs: load it eagerly again.
		fs.appendFileSync(toolOnly, "\n// edited\n");
		expect(await partition("native")).toEqual({
			eager: [toolOnly, withShortcut, ...drawing, neverLoaded],
			deferred: [todoBackend],
		});
	});

	it("binds a deferred extension into the live session and replays session_start to it alone", async () => {
		const logPath = kit.dir.join("session-start.log");
		const eagerPath = extension("eager.ts", logSessionStart(logPath, "eager"));
		const deferredPath = extension("deferred.ts", DEFERRED_TOOL_EXTENSION(logPath));
		const eventBus = new EventBus();
		const session = await kit.start({
			model: undefined,
			settings: Settings.isolated(),
			eventBus,
			disableExtensionDiscovery: undefined,
			preloadedExtensions: await loadExtensions([eagerPath], kit.dir.path(), eventBus),
			deferredExtensionPaths: [deferredPath],
			rules: [],
			preloadedCustomToolPaths: [],
			toolNames: ["read"],
		});

		await session.extensionRunner!.emit({ type: "session_start" });
		expect(session.getAllToolNames()).not.toContain("deferred_probe");

		await session.loadDeferredExtensions();
		expect(session.getAllToolNames()).toContain("deferred_probe");
		expect(session.getEnabledToolNames()).toContain("deferred_probe");
		expect(fs.readFileSync(logPath, "utf8")).toBe("eager\ndeferred\n");
		// Subagents and forks inherit the deferred source like an eager one.
		expect(session.extensionPaths).toContain(deferredPath);
	});

	it("binds a shortcut before editor setup after only a transitive helper changes", async () => {
		const storage = await AgentStorage.open(kit.dir.join("agent.db"));
		extension("helper.ts", DEFERRED_TOOL_EXTENSION(kit.dir.join("unused.log")));
		const entry = kit.dir.join("entry.ts");
		await Bun.write(kit.dir.join("bridge.ts"), 'export {default} from "./helper.ts";');
		await Bun.write(entry, 'export {default} from "./bridge.ts";');
		const loaded = await loadExtensions([entry], kit.dir.path());
		expect(loaded.errors).toEqual([]);
		await recordStartupVerdicts(storage, loaded.extensions);
		const partition = () => partitionStartupExtensions(storage, [entry], kit.dir.path(), "native");
		expect((await partition()).deferred).toEqual([entry]);
		extension("helper.ts", 'pi.registerShortcut("ctrl+shift+y",{handler(){}});');
		const { eager } = await partition();
		expect(eager).toEqual([entry]);
		const session = await kit.start({ preloadedExtensions: await loadExtensions(eager, kit.dir.path()) });
		expect(session.extensionRunner!.getShortcuts().has("ctrl+shift+y")).toBe(true);
	});

	it("keeps computed dependencies eager after a successful load", async () => {
		const storage = await AgentStorage.open(kit.dir.join("agent.db"));
		const entry = extension("computed.ts", 'const name="node:fs"; require(name);');
		const loaded = await loadExtensions([entry], kit.dir.path());
		expect(loaded.errors).toEqual([]);
		await recordStartupVerdicts(storage, loaded.extensions);
		expect((await partitionStartupExtensions(storage, [entry], kit.dir.path(), "native")).eager).toEqual([entry]);
	});

	it("acknowledges a startup prompt and sends it after later handlers register tools", async () => {
		kit.authStorage.keys.setRuntime("mock", "test-key");
		const sent = Promise.withResolvers<string[]>();
		const model = createMockModel({
			handler: context => {
				sent.resolve(context.tools?.map(tool => tool.name) ?? []);
				return { content: ["done"] };
			},
		});
		const session = await kit.start({
			model,
			toolNames: ["read"],
			extensions: [
				pi =>
					void pi.on("session_start", async () => {
						await session.prompt("hello");
					}),
				pi =>
					void pi.on("session_start", () => {
						pi.registerTool({
							name: "late_probe",
							label: "Late probe",
							description: "Tool from a later handler",
							parameters: pi.typebox.Type.Object({}),
							execute: async () => ({ content: [], details: {} }),
						});
					}),
			],
		});
		session.agent.streamFn = model.stream;
		session.setDeferredExtensionLoader(async () => {
			await session.extensionRunner!.emit({ type: "session_start" });
		});
		await session.loadDeferredExtensions();
		expect(await sent.promise).toContain("late_probe");
		await session.waitForIdle();
	});

	it("waits for another session's loader inside a deferred load", async () => {
		const owner = await kit.start();
		kit.authStorage.keys.setRuntime("mock", "test-key");
		const order: string[] = [];
		const model = createMockModel({
			handler: () => {
				order.push("request");
				return { content: ["done"] };
			},
		});
		const other = await kit.start({ model });
		other.agent.streamFn = model.stream;
		other.setDeferredExtensionLoader(async () => {
			order.push("other");
		});
		owner.setDeferredExtensionLoader(async () => {
			await other.prompt("another session");
		});
		await owner.loadDeferredExtensions();
		expect(order).toEqual(["other", "request"]);
	});

	it("skips a source disabled during import and binds it once on re-enable", async () => {
		const fleet = kit.dir.join("fleet");
		const path = kit.dir.join("fleet/paused.ts");
		const log = kit.dir.join("start.log");
		const started = kit.dir.join("started");
		const resume = kit.dir.join("resume");
		await Bun.write(
			path,
			`
			await Bun.write(${JSON.stringify(started)}, "");
			while (!(await Bun.file(${JSON.stringify(resume)}).exists())) await Bun.sleep(5);
			export default function(pi) { ${DEFERRED_TOOL_EXTENSION(log)} }
		`,
		);
		const settings = Settings.isolated({ extensions: [fleet] });
		const session = await kit.start({
			settings,
			disableExtensionDiscovery: undefined,
			toolNames: ["read"],
			preloadedExtensions: await loadExtensions([], kit.dir.path()),
			deferredExtensionPaths: [path],
			rules: [],
			preloadedCustomToolPaths: [],
		});
		await session.extensionRunner!.emit({ type: "session_start" });
		const loading = session.loadDeferredExtensions();
		try {
			await waitFor(() => Bun.file(started).exists(), 3000);
			cfgDisabledExtensionList.set(settings, ["extension-module:paused"]);
		} finally {
			await Bun.write(resume, "");
		}
		await loading;
		await session.refreshProjectScope();
		expect(await Bun.file(log).exists()).toBe(false);
		expect(session.extensionPaths).not.toContain(path);
		expect(session.getAllToolNames()).not.toContain("deferred_probe");
		cfgDisabledExtensionList.set(settings, []);
		await session.refreshProjectScope();
		expect(await Bun.file(log).text()).toBe("deferred\n");
		expect(session.extensionPaths).toContain(path);
		expect(session.getEnabledToolNames()).toContain("deferred_probe");
	});
});
