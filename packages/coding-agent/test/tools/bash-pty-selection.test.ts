import { afterEach, describe, expect, it } from "bun:test";
import { applyPatchShellInput } from "@oh-my-pi/pi-coding-agent/tools/bash-apply-patch";
import { canUseInteractiveBashPty } from "@oh-my-pi/pi-coding-agent/tools/bash-pty-selection";

const originalPlatform = process.platform;
const originalNoPty = Bun.env.PI_NO_PTY;
const UI = { hasUI: true, ui: {} };

afterEach(() => {
	Object.defineProperty(process, "platform", { value: originalPlatform });
	if (originalNoPty === undefined) delete Bun.env.PI_NO_PTY;
	else Bun.env.PI_NO_PTY = originalNoPty;
});

it("canUseInteractiveBashPty requires a request and a UI on every platform, and honors PI_NO_PTY", () => {
	delete Bun.env.PI_NO_PTY;
	for (const value of ["win32", "linux"]) {
		Object.defineProperty(process, "platform", { value });
		expect(canUseInteractiveBashPty(true, UI)).toBe(true);
		expect(canUseInteractiveBashPty(false, UI)).toBe(false);
		expect(canUseInteractiveBashPty(true, undefined)).toBe(false);
	}
	Bun.env.PI_NO_PTY = "1";
	expect(canUseInteractiveBashPty(true, UI)).toBe(false);
});

describe("applyPatchShellInput", () => {
	const PATCH = "*** Begin Patch\n*** Update File: a.ts\n@@\n-const a = `$x`;\n+const a = 1;\n*** End Patch";

	it("takes a Codex-style patch literally from a heredoc or a quoted argument", () => {
		expect(applyPatchShellInput(`apply_patch <<'EOF'\n${PATCH}\nEOF\n`)).toBe(PATCH);
		expect(applyPatchShellInput(`apply_patch <<EOF\n${PATCH}\nEOF`)).toBe(PATCH);
		expect(applyPatchShellInput(`apply_patch '${PATCH}'`)).toBe(PATCH);
		expect(applyPatchShellInput(`apply_patch "${PATCH.replaceAll("`", "\\`").replaceAll("$", "\\$")}"`)).toBe(PATCH);
	});

	it("tells an unparsable apply_patch call (null) from a command that runs something else (undefined)", () => {
		expect(applyPatchShellInput("apply_patch < fix.patch")).toBeNull();
		expect(applyPatchShellInput("apply_patcher x")).toBeUndefined();
		expect(applyPatchShellInput("git apply fix.patch")).toBeUndefined();
	});
});
