import { describe, expect, it } from "bun:test";
import * as path from "node:path";
import { IpcServer } from "@oh-my-pi/pi-natives";
import { TempDir } from "@oh-my-pi/pi-utils";
import { createDaemonBrokerClient } from "../../src/launch/client";
import { daemonBrokerEndpoint } from "../../src/launch/paths";
import { type DaemonOperation, type DaemonRpcResult, parseDaemonWireRequest } from "../../src/launch/protocol";

interface ReceivedRequest {
	connection: number;
	op: DaemonOperation["op"];
}

/**
 * Stand-in broker: `answer` returns the result to send, or undefined to close the
 * connection without answering, as a broker handing its scope off does.
 */
async function listenAsBroker(
	runtimeDir: string,
	answer: (request: ReceivedRequest) => DaemonRpcResult | undefined,
): Promise<{ server: IpcServer; received: ReceivedRequest[] }> {
	const received: ReceivedRequest[] = [];
	let connections = 0;
	const server = await IpcServer.listen(daemonBrokerEndpoint(runtimeDir), { framing: "lines" }, socket => {
		const connection = connections++;
		socket.start(
			line => {
				const wire = parseDaemonWireRequest(JSON.parse(line));
				const request = { connection, op: wire.operation.op };
				received.push(request);
				const result = answer(request);
				if (result) socket.send(JSON.stringify({ id: wire.id, ok: true, result }));
				else socket.destroy();
			},
			() => {},
		);
	});
	return { server, received };
}

describe.skipIf(process.platform === "win32")("daemon broker client request on a dropped connection", () => {
	it("asks a read-only request again on a fresh connection", async () => {
		using tempDir = TempDir.createSync("@omp-launch-dropped-read-");
		const runtimeDir = path.join(tempDir.path(), "runtime");
		const client = await createDaemonBrokerClient(tempDir.path(), { runtimeDir });
		const { server, received } = await listenAsBroker(runtimeDir, request => {
			if (request.op === "ping") return { op: "ping", projectDir: client.projectDir };
			return request.connection === 0 ? undefined : { op: "list", daemons: [] };
		});
		try {
			expect((await client.request({ op: "ping" })).op).toBe("ping");
			expect(await client.request({ op: "list" })).toEqual({ op: "list", daemons: [] });
			expect(received).toEqual([
				{ connection: 0, op: "ping" },
				{ connection: 0, op: "list" },
				{ connection: 1, op: "list" },
			]);
		} finally {
			client.close();
			await server.close();
		}
	});

	it("does not send a mutating request twice", async () => {
		using tempDir = TempDir.createSync("@omp-launch-dropped-send-");
		const runtimeDir = path.join(tempDir.path(), "runtime");
		const client = await createDaemonBrokerClient(tempDir.path(), { runtimeDir });
		const { server, received } = await listenAsBroker(runtimeDir, () => undefined);
		try {
			await expect(client.request({ op: "send", name: "worker", data: "input\n" })).rejects.toThrow(
				"Daemon broker connection closed",
			);
			expect(received).toEqual([{ connection: 0, op: "send" }]);
		} finally {
			client.close();
			await server.close();
		}
	});
});
