import { randomUUID } from "node:crypto";
import { config } from "../config.js";
import { CodexAuthProvider } from "../auth/providers/codex.js";
import type {
  Adapter,
  ChatCompletionRequest,
  ChatMessage,
  ChatTool,
} from "./types.js";

export class CodexAdapter implements Adapter {
  public name = "codex";

  public supportsModel(model: string): boolean {
    const m = model.toLowerCase();
    return (
      m.startsWith("codex/") ||
      m === "codex" ||
      m.startsWith("gpt-6") ||
      m.startsWith("gpt-5.6") ||
      m.startsWith("gpt-5.5") ||
      m.startsWith("gpt-5.2")
    );
  }

  private normalizeModel(model: string): string {
    let clean = model;
    if (clean.startsWith("codex/")) clean = clean.slice(6);
    if (clean === "codex" || !clean) return config.codex.defaultModel;
    return clean;
  }

  public async handleStream(
    req: ChatCompletionRequest,
    onChunk: (chunk: string) => void,
    signal?: AbortSignal
  ): Promise<void> {
    const creds = CodexAuthProvider.getCredentials();
    if (!creds) {
      throw new Error(
        "No active Codex ChatGPT session found in ~/.codex/auth.json. Run `codex login` or set CODEX_ACCESS_TOKEN."
      );
    }

    const model = this.normalizeModel(req.model);
    const sessionId = randomUUID();
    const installationId = randomUUID();

    /* Translate messages to Responses API input format */
    const input: Array<{
      role: string;
      content: Array<Record<string, unknown>>;
    }> = [];

    let instructions = "You are a helpful coding assistant.";

    for (const msg of req.messages) {
      if (msg.role === "system") {
        if (msg.content) {
          instructions = msg.content;
        }
        continue;
      }

      if (msg.role === "tool") {
        input.push({
          role: "tool",
          content: [
            {
              type: "function_call_output",
              call_id: msg.tool_call_id || "",
              output: msg.content || "",
            },
          ],
        });
        continue;
      }

      if (msg.role === "assistant") {
        const parts: Array<Record<string, unknown>> = [];
        if (msg.content) {
          parts.push({
            type: "output_text",
            text: msg.content,
          });
        }
        if (msg.tool_calls && msg.tool_calls.length > 0) {
          for (const tc of msg.tool_calls) {
            parts.push({
              type: "function_call",
              call_id: tc.id,
              name: tc.function.name,
              arguments: tc.function.arguments,
            });
          }
        }
        if (parts.length > 0) {
          input.push({ role: "assistant", content: parts });
        }
        continue;
      }

      /* User message */
      input.push({
        role: "user",
        content: [
          {
            type: "input_text",
            text: msg.content || "",
          },
        ],
      });
    }

    /* Convert tools to Responses schema */
    const tools = (req.tools || []).map((t: ChatTool) => ({
      type: "function",
      name: t.function.name,
      description: t.function.description || "",
      parameters: t.function.parameters || { type: "object", properties: {} },
    }));

    const payload: Record<string, unknown> = {
      model,
      instructions,
      input,
      tools: tools.length > 0 ? tools : undefined,
      tool_choice: tools.length > 0 ? (req.tool_choice || "auto") : undefined,
      parallel_tool_calls: tools.length > 0 ? true : undefined,
      reasoning: { effort: "medium", summary: "auto" },
      store: false,
      stream: true,
      prompt_cache_key: req.prompt_cache_key,
    };

    const url = `${config.codex.baseUrl.replace(/\/+$/, "")}/codex/responses`;

    const res = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${creds.accessToken}`,
        "chatgpt-account-id": creds.accountId,
        "Content-Type": "application/json",
        Accept: "text/event-stream",
        originator: "codex_cli_rs",
        session_id: sessionId,
        "x-codex-installation-id": installationId,
      },
      body: JSON.stringify(payload),
      signal,
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Codex upstream error (${res.status}): ${errText}`);
    }

    if (!res.body) {
      throw new Error("Codex upstream returned an empty response stream.");
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    const completionId = `chatcmpl-${randomUUID()}`;
    const created = Math.floor(Date.now() / 1000);
    let toolCallIndex = 0;
    const activeToolCalls = new Map<string, { index: number; id: string; name: string }>();

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() || "";

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith("data:")) continue;

          const jsonStr = trimmed.slice(5).trim();
          if (!jsonStr) continue;

          try {
            const data = JSON.parse(jsonStr);
            const eventType = data.type;

            /* Text stream delta */
            if (eventType === "response.output_text.delta" && data.delta) {
              const chunk = {
                id: completionId,
                object: "chat.completion.chunk",
                created,
                model,
                choices: [
                  {
                    index: 0,
                    delta: { content: data.delta },
                    finish_reason: null,
                  },
                ],
              };
              onChunk(`data: ${JSON.stringify(chunk)}\n\n`);
            }

            /* Tool call output item started */
            if (eventType === "response.output_item.added" && data.item?.type === "function_call") {
              const item = data.item;
              const idx = toolCallIndex++;
              activeToolCalls.set(item.id, { index: idx, id: item.id, name: item.name });

              const chunk = {
                id: completionId,
                object: "chat.completion.chunk",
                created,
                model,
                choices: [
                  {
                    index: 0,
                    delta: {
                      tool_calls: [
                        {
                          index: idx,
                          id: item.id,
                          type: "function",
                          function: {
                            name: item.name,
                            arguments: "",
                          },
                        },
                      ],
                    },
                    finish_reason: null,
                  },
                ],
              };
              onChunk(`data: ${JSON.stringify(chunk)}\n\n`);
            }

            /* Tool call argument deltas */
            if (eventType === "response.function_call_arguments.delta" && data.delta) {
              const active = data.item_id ? activeToolCalls.get(data.item_id) : undefined;
              const idx = active ? active.index : 0;

              const chunk = {
                id: completionId,
                object: "chat.completion.chunk",
                created,
                model,
                choices: [
                  {
                    index: 0,
                    delta: {
                      tool_calls: [
                        {
                          index: idx,
                          function: {
                            arguments: data.delta,
                          },
                        },
                      ],
                    },
                    finish_reason: null,
                  },
                ],
              };
              onChunk(`data: ${JSON.stringify(chunk)}\n\n`);
            }

            /* Response completed with exact usage accounting */
            if (eventType === "response.completed") {
              const resp = data.response;
              const u = resp?.usage;
              const hasTools = activeToolCalls.size > 0;

              const chunk: Record<string, unknown> = {
                id: completionId,
                object: "chat.completion.chunk",
                created,
                model,
                choices: [
                  {
                    index: 0,
                    delta: {},
                    finish_reason: hasTools ? "tool_calls" : "stop",
                  },
                ],
              };

              if (u) {
                chunk.usage = {
                  prompt_tokens: u.input_tokens || 0,
                  completion_tokens: u.output_tokens || 0,
                  total_tokens: u.total_tokens || 0,
                  reported: typeof u.input_tokens === "number" && typeof u.output_tokens === "number",
                  cached_input_tokens: u.input_tokens_details?.cached_tokens,
                  reasoning_tokens: u.output_tokens_details?.reasoning_tokens,
                };
              } else {
                chunk.usage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, reported: false };
              }

              onChunk(`data: ${JSON.stringify(chunk)}\n\n`);
            }
          } catch {
            /* Skip malformed JSON lines */
          }
        }
      }
    } finally {
      reader.releaseLock();
    }

    onChunk("data: [DONE]\n\n");
  }

  public async handleUnary(
    req: ChatCompletionRequest,
    signal?: AbortSignal
  ): Promise<Record<string, unknown>> {
    let fullContent = "";
    const toolCalls: Array<{
      id: string;
      type: "function";
      function: { name: string; arguments: string };
    }> = [];
    let usage: { prompt_tokens: number; completion_tokens: number; total_tokens: number } | undefined;

    await this.handleStream(
      req,
      (rawChunk) => {
        const lines = rawChunk.split("\n");
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith("data:") || trimmed === "data: [DONE]") continue;
          try {
            const data = JSON.parse(trimmed.slice(5).trim());
            const delta = data.choices?.[0]?.delta;
            if (delta?.content) {
              fullContent += delta.content;
            }
            if (delta?.tool_calls) {
              for (const tc of delta.tool_calls) {
                const existing = toolCalls[tc.index];
                if (!existing) {
                  toolCalls[tc.index] = {
                    id: tc.id || "",
                    type: "function",
                    function: {
                      name: tc.function?.name || "",
                      arguments: tc.function?.arguments || "",
                    },
                  };
                } else {
                  if (tc.id) existing.id = tc.id;
                  if (tc.function?.name) existing.function.name = tc.function.name;
                  if (tc.function?.arguments) existing.function.arguments += tc.function.arguments;
                }
              }
            }
            if (data.usage) {
              usage = data.usage;
            }
          } catch {}
        }
      },
      signal
    );

    return {
      id: `chatcmpl-${randomUUID()}`,
      object: "chat.completion",
      created: Math.floor(Date.now() / 1000),
      model: req.model,
      choices: [
        {
          index: 0,
          message: {
            role: "assistant",
            content: fullContent || null,
            tool_calls: toolCalls.length > 0 ? toolCalls : undefined,
          },
          finish_reason: toolCalls.length > 0 ? "tool_calls" : "stop",
        },
      ],
      usage: usage || {
        prompt_tokens: 0,
        completion_tokens: 0,
        total_tokens: 0,
      },
    };
  }
}
