// The one place that knows where @tensorpass/aiconnect lives.
//
// By default this loads the published npm package (see package.json), so the
// harness runs against the actual public exports: runConversation,
// decideApproval, createApprovalMemory from the package root, and
// issueApprovalToken / verifyApprovalToken / MemoryApprovalTokenStore /
// IDEMPOTENCY_KEY_META from the approval-token entry, and McpToolSource from
// the mcp entry. Nothing here reimplements SDK behaviour.
//
// To run against a local build instead, set all three paths:
//   AICONNECT_DIST=/path/to/packages/core/dist/index.js \
//   AICONNECT_TOKEN_DIST=/path/to/packages/core/dist/approvalToken.js \
//   AICONNECT_MCP_DIST=/path/to/packages/core/dist/mcpToolSource.js node --test
import { pathToFileURL } from 'node:url';

const root = process.env.AICONNECT_DIST ?? '@tensorpass/aiconnect';
const token = process.env.AICONNECT_TOKEN_DIST ?? '@tensorpass/aiconnect/approval-token';
const mcpEntry = process.env.AICONNECT_MCP_DIST ?? '@tensorpass/aiconnect/mcp';

const asUrl = (p) => (p.startsWith('@') || p.startsWith('node:') ? p : pathToFileURL(p).href);

export const sdk = await import(asUrl(root));
export const approvalToken = await import(asUrl(token));
export const mcp = await import(asUrl(mcpEntry));
export const sdkSource = root;
