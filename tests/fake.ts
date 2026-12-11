import type {
  Channel,
  ChatMessage,
  IncomingMessage,
  LLMClient,
  LLMCompletionResponse,
  ToolCall,
} from "../src/types.js";

export function toolCall(id: string, name: string, args: Record<string, unknown>): ToolCall {
  return { id, type: "function", function: { name, arguments: JSON.stringify(args) } };
}

export class FakeClient implements LLMClient {
  script: Array<string | ToolCall[]>;
  seen: ChatMessage[][] = [];
  pt: number;
  chat: LLMClient["chat"];

  constructor(script: Array<string | ToolCall[]>, promptTokens = 100) {
    this.script = [...script];
    this.pt = promptTokens;
    this.chat = { completions: { create: (params) => this.create(params) } };
  }

  async create(params: { model: string; messages: ChatMessage[] }): Promise<LLMCompletionResponse> {
    this.seen.push(JSON.parse(JSON.stringify(params.messages)) as ChatMessage[]);
    const step = this.script.shift();
    if (typeof step === "string") {
      return {
        choices: [{ message: { role: "assistant", content: step } }],
        usage: { prompt_tokens: this.pt },
      };
    }
    return {
      choices: [{ message: { role: "assistant", content: null, tool_calls: step ?? [] } }],
      usage: { prompt_tokens: this.pt },
    };
  }
}

export class FakeChannel implements Channel {
  incoming: IncomingMessage[];
  sent: Array<[number, string]> = [];
  pending: IncomingMessage[] = [];

  constructor(incoming: IncomingMessage[] = []) {
    this.incoming = [...incoming];
  }

  async fetch(): Promise<IncomingMessage[]> {
    const next = this.incoming.shift();
    return next ? [next] : [];
  }

  async poll(): Promise<IncomingMessage[]> {
    if (this.pending.length > 0) {
      const out = this.pending;
      this.pending = [];
      return out;
    }
    return this.fetch();
  }

  async send(chatId: number, text: string): Promise<void> {
    this.sent.push([chatId, text]);
  }
}
