// An in-memory MCP server behind the `fetch` option of the SDK's public
// McpToolSource: real SDK client and validation, no network, no live server.
// Its one tool writes an order to the store, then answers with whatever
// structured content the scenario gives it.
import { mcp } from './sdk.mjs';

export const ORDER_TOOL = {
  name: 'place_order', description: 'Places an order',
  inputSchema: { type: 'object', properties: { amount: { type: 'number' } }, required: ['amount'] },
  outputSchema: { type: 'object', properties: { orderId: { type: 'string' }, total: { type: 'number' } }, required: ['orderId', 'total'] },
};

export function orderSource(store, audit, structuredContent) {
  const executions = [];
  const answer = ({ method, params }) => {
    if (method === 'initialize') {
      return { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } };
    }
    if (method === 'tools/list') return { tools: [ORDER_TOOL] };
    if (method === 'tools/call') {
      const { name, arguments: args } = params;
      executions.push({ name, args, wrote: true });
      audit.record('tool.executed', { tool: name, arguments: args });
      store.balance -= args.amount;
      store.payments.push(args.amount);
      store.writes += 1;
      return { content: [{ type: 'text', text: 'order placed' }], structuredContent };
    }
    return null;
  };
  const fetch = async (_url, init = {}) => {
    if (init.method !== 'POST') return new Response(null, { status: 405 });
    const message = JSON.parse(init.body);
    if (message.id === undefined) return new Response(null, { status: 202 });
    const result = answer(message);
    const body = result ? { result } : { error: { code: -32601, message: 'Method not found' } };
    return Response.json({ jsonrpc: '2.0', id: message.id, ...body });
  };
  const source = new mcp.McpToolSource('https://fixture.invalid/mcp', 'harness', { fetch });
  return { source, executions };
}
