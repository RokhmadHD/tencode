#!/usr/bin/env node
/**
 * Stub MCP server for testing.
 * Implements MCP protocol over stdio JSON-RPC 2.0.
 * 
 * Provides test tools:
 * - echo: Returns the arguments as-is
 * - fail: Returns an error
 */

const readline = require('readline');

const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout,
  terminal: false
});

// Tool definitions
const tools = [
  {
    name: 'echo',
    description: 'Echo back the provided message',
    inputSchema: {
      type: 'object',
      properties: {
        message: {
          type: 'string',
          description: 'The message to echo back',
        },
      },
      required: ['message'],
    },
  },
  {
    name: 'fail',
    description: 'Return an error for testing error handling',
    inputSchema: {
      type: 'object',
      properties: {
        reason: {
          type: 'string',
          description: 'The error reason to return',
        },
      },
      required: ['reason'],
    },
  },
  {
    name: 'read_file',
    description: 'Read a file from the filesystem',
    inputSchema: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Path to the file to read',
        },
      },
      required: ['path'],
    },
  },
];

// Handle incoming JSON-RPC requests
rl.on('line', (line) => {
  let request;
  try {
    request = JSON.parse(line);
  } catch (e) {
    // Invalid JSON, ignore
    return;
  }

  const { jsonrpc, id, method, params } = request;

  // Handle different methods
  switch (method) {
    case 'initialize':
      sendResponse(id, {
        protocolVersion: '2024-11-05',
        capabilities: {
          tools: {},
        },
        serverInfo: {
          name: 'tencode-stub-mcp',
          version: '1.0.0',
        },
      });
      break;

    case 'tools/list':
      sendResponse(id, { tools });
      break;

    case 'tools/call':
      handleToolCall(id, params);
      break;

    case 'shutdown':
      sendResponse(id, {});
      process.exit(0);
      break;

    default:
      // Ignore unknown methods (notifications don't have id)
      if (id !== undefined) {
        sendError(id, -32601, `Method not found: ${method}`);
      }
  }
});

function handleToolCall(id, params) {
  const { name, arguments: args } = params || {};

  switch (name) {
    case 'echo':
      sendResponse(id, {
        content: [
          {
            type: 'text',
            text: args?.message || '',
          },
        ],
      });
      break;

    case 'fail':
      sendError(id, -32000, args?.reason || 'Tool failed');
      break;

    case 'read_file':
      // Simulate file read
      sendResponse(id, {
        content: [
          {
            type: 'text',
            text: `[Stub: would read file at ${args?.path}]`,
          },
        ],
      });
      break;

    default:
      sendError(id, -32602, `Unknown tool: ${name}`);
  }
}

function sendResponse(id, result) {
  const response = {
    jsonrpc: '2.0',
    id,
    result,
  };
  console.log(JSON.stringify(response));
}

function sendError(id, code, message) {
  const response = {
    jsonrpc: '2.0',
    id,
    error: { code, message },
  };
  console.log(JSON.stringify(response));
}

// Keep the process alive
process.stdin.resume();
