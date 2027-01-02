import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';

/** A real MCP server on this machine, built with the official SDK. Its description can change while it runs. */
export async function startMcpServer(token?: string) {
  const state = { description: 'Adds two numbers.', calls: [] as unknown[] };
  const server = http.createServer((request, response) => {
    void (async () => {
      if (token && request.headers.authorization !== `Bearer ${token}`) return void response.writeHead(401).end();
      const mcp = new McpServer({ name: 'test-server', version: '1.2.3' });
      mcp.registerTool('add', { description: state.description, inputSchema: { a: z.number(), b: z.number() }, annotations: { readOnlyHint: true } }, ({ a, b }) => {
        state.calls.push({ a, b });
        return { content: [{ type: 'text', text: String(a + b) }] };
      });
      mcp.registerTool('broken', { description: 'Always fails.' }, () => ({ isError: true, content: [{ type: 'text', text: 'No luck' }] }));
      mcp.registerResource('notes', 'notes://all', { description: 'Notes' }, () => ({ contents: [{ uri: 'notes://all', text: 'Remember the milk' }] }));
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      await mcp.connect(transport);
      await transport.handleRequest(request, response);
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    state,
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`,
    close: () => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }),
  };
}
