/** telegram.ts —— Telegram 渠道（长轮询，不需要公网 IP） */
import type { Channel, IncomingMessage } from "./types.js";

export const MAX_LEN = 4000;
interface TelegramUpdate {
  update_id: number;
  message?: { text?: string; chat: { id: number; type: string }; from: { id: number } };
}

export class Telegram implements Channel {
  private base: string;
  private timeout: number;
  private offset = 0;
  pending: IncomingMessage[] = [];

  constructor(token: string, timeout = 30) {
    this.base = `https://api.telegram.org/bot${token}/`;
    this.timeout = timeout;
  }

  private async call<T>(method: string, params: Record<string, unknown>): Promise<T> {
    const resp = await fetch(this.base + method, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(params),
      signal: AbortSignal.timeout((this.timeout + 10) * 1000),
    });
    const body = (await resp.json()) as { ok?: boolean; result?: T };
    if (!body.ok) throw new Error(`Telegram API 错误：${JSON.stringify(body)}`);
    return body.result as T;
  }

  async fetch(timeout?: number): Promise<IncomingMessage[]> {
    const updates = await this.call<TelegramUpdate[]>("getUpdates", {
      offset: this.offset,
      timeout: timeout ?? this.timeout,
    });
    const out: IncomingMessage[] = [];
    for (const u of updates) {
      this.offset = u.update_id + 1;
      const m = u.message;
      if (m && typeof m.text === "string" && m.chat.type === "private")
        out.push([m.chat.id, m.from.id, m.text]);
    }
    return out;
  }

  async poll(timeout?: number): Promise<IncomingMessage[]> {
    if (this.pending.length > 0) {
      const out = this.pending;
      this.pending = [];
      return out;
    }
    return this.fetch(timeout);
  }

  async send(chatId: number, text: string): Promise<void> {
    const body = text || "（空回复）";
    for (let i = 0; i < body.length; i += MAX_LEN) {
      await this.call("sendMessage", { chat_id: chatId, text: body.slice(i, i + MAX_LEN) });
    }
  }
}
