export interface ToolCall {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
}

export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
}

export interface ToolSchema {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface LLMCompletionResponse {
  choices: Array<{
    message: {
      role: "assistant";
      content?: string | null;
      tool_calls?: ToolCall[];
    };
  }>;
  usage?: {
    prompt_tokens?: number;
  } | null;
}

export interface LLMClient {
  chat: {
    completions: {
      create(params: {
        model: string;
        messages: ChatMessage[];
        tools?: ToolSchema[];
      }): Promise<LLMCompletionResponse>;
    };
  };
}

export type AskAnswer = "y" | "n" | "a";
export type AskResult = [AskAnswer, string];
export type AskFn = (
  name: string,
  args: Record<string, unknown>,
) => AskResult | Promise<AskResult>;

export type LogFn = (msg: string) => void;

export type PlanStatus = "pending" | "in_progress" | "completed";

export interface PlanStep {
  step: string;
  status: PlanStatus;
}

export type TaskKind = "task" | "heartbeat";

export interface ScheduledTask {
  id: string;
  spec: string;
  prompt: string;
  chat_id: number;
  allow: string[];
  kind: TaskKind;
  next_run: string;
}

export type IncomingMessage = [chatId: number, userId: number, text: string];

export interface Channel {
  pending: IncomingMessage[];
  fetch(timeout?: number): Promise<IncomingMessage[]>;
  poll(timeout?: number): Promise<IncomingMessage[]>;
  send(chatId: number, text: string): Promise<void>;
}
