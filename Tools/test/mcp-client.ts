/** Calls tools the way an agent does: through the built MCP server over an in-memory transport. */

import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { McpServer } from "@modelcontextprotocol/server";

import { registerServerTools } from "../src/tools/server.js";
import { registerUiTools } from "../src/tools/ui.js";
import type { ToolResult } from "../src/types.js";

type Content = { type: string; text?: string; data?: string };
export type Call = (name: string, args?: Record<string, unknown>) => Promise<ToolResult & { content: Content[] }>;

export async function connectTools(): Promise<{ call: Call; close: () => Promise<void> }> {
  const server = new McpServer({ name: "test", version: "0" });
  registerServerTools(server);
  registerUiTools(server);
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const call: Call = async (name, args = {}) => {
    const res = await client.callTool({ name, arguments: args }, { timeout: 120_000 });
    const content = res.content as Content[];
    return { ...(JSON.parse(content[0].text ?? "{}") as ToolResult), content };
  };
  return { call, close: () => client.close() };
}
