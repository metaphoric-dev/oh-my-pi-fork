import { describe, expect, it } from "bun:test";
import { parseToolCallArguments } from "../src/utils/tool-call-arguments";

describe("parseToolCallArguments", () => {
	it.each(["null}", "[]]", "true", '[{"command":"echo"}]'])("reports non-object arguments %s", raw => {
		expect(parseToolCallArguments(raw)).toEqual({ __parseError: expect.any(String), __rawJson: raw });
	});

	it("preserves nested arguments when repairing redundant closers", () => {
		expect(parseToolCallArguments('{"filter":{"ids":[1,2]}}}]')).toEqual({ filter: { ids: [1, 2] } });
	});

	it("accepts missing and blank arguments for zero-argument tools", () => {
		expect(parseToolCallArguments(undefined)).toEqual({});
		expect(parseToolCallArguments("  ")).toEqual({});
	});
});
