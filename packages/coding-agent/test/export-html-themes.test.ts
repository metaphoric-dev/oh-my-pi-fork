import { describe, expect, it } from "bun:test";
import { parseExportArgs } from "@oh-my-pi/pi-coding-agent/export/html/args";

describe("HTML export themes", () => {
	it("parses the optional user-theme flag before or after the output path", () => {
		expect(parseExportArgs("--themes export.html")).toEqual({ outputPath: "export.html", useUserThemes: true });
		expect(parseExportArgs("export.html --themes")).toEqual({ outputPath: "export.html", useUserThemes: true });
		expect(parseExportArgs("")).toEqual({ outputPath: undefined, useUserThemes: false });
		expect(() => parseExportArgs("one.html two.html")).toThrow("Usage: /export [--themes] [path]");
	});

	for (const separator of ["\n", "\r\n"]) {
		const newline = separator === "\n" ? "LF" : "CRLF";
		it(`recognizes --themes before a quoted path across ${newline}`, () => {
			expect(parseExportArgs(`--themes${separator}"my report.html"`)).toEqual({
				outputPath: "my report.html",
				useUserThemes: true,
			});
		});

		it(`recognizes --themes after a quoted path across ${newline} and preserves quoted newlines`, () => {
			expect(parseExportArgs(`'my\nreport.html'${separator}--themes`)).toEqual({
				outputPath: "my\nreport.html",
				useUserThemes: true,
			});
		});
	}

	it("keeps a quoted path with spaces, and Windows backslashes, as one path", () => {
		expect(parseExportArgs('--themes "my export.html"')).toEqual({
			outputPath: "my export.html",
			useUserThemes: true,
		});
		expect(parseExportArgs("'C:\\Users\\me\\My Docs\\out.html'").outputPath).toBe("C:\\Users\\me\\My Docs\\out.html");
	});
});
