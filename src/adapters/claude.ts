import { randomUUID } from "node:crypto";
import { config } from "../config.js";
import { ClaudeAuthProvider } from "../auth/providers/claude.js";
import type {
  Adapter,
  ChatCompletionRequest,
  ChatMessage,
  ChatTool,
} from "./types.js";

export class ClaudeAdapter implements Adapter {
  public name = "claude";

  public supportsModel(model: string): boolean {
    const m = model.toLowerCase();
    return (
      m.startsWith("claude/") ||
      m === "claude"
    );
  }

  private normalizeModel(model: string): string {
    let clean = model;
    if (clean.startsWith("claude/")) clean = clean.slice(7);
    if (clean === "claude" || !clean) return config.claude.defaultModel;

    /* Aliases */
    if (clean === "sonnet") return "claude-sonnet-5";
    if (clean === "opus") return "claude-opus-5-5";
    if (clean === "haiku") return "claude-haiku-4-5";

    return clean;
  }

  public convertContent(content: unknown): Array<Record<string, unknown>> | string {
    if (typeof content === "string") return content;
    if (!Array.isArray(content)) return content ? String(content) : "";

    const blocks: Array<Record<string, unknown>> = [];
    for (const item of content as any[]) {
      if (typeof item === "string") {
        blocks.push({ type: "text", text: item });
      } else if (item?.type === "text" && typeof item.text === "string") {
        blocks.push({ type: "text", text: item.text });
      } else if (item?.type === "image_url") {
        const rawUrl = typeof item.image_url === "string" ? item.image_url : item.image_url?.url || "";
        const match = /^data:([^;]+);base64,(.+)$/s.exec(rawUrl);
        if (match) {
          blocks.push({
            type: "image",
            source: {
              type: "base64",
              media_type: match[1],
              data: match[2].trim(),
            },
          });
        } else if (rawUrl.startsWith("http://") || rawUrl.startsWith("https://")) {
          blocks.push({
            type: "image",
            source: {
              type: "url",
              url: rawUrl,
            },
          });
        }
      } else if (item?.type === "image" && item.source) {
        blocks.push(item);
      }
    }

    return blocks.length > 0 ? blocks : "";
  }

  public convertMessages(reqMessages: ChatMessage[]): {
    systemBlocks: Array<{ type: string; text: string }>;
    messages: Array<{
      role: "user" | "assistant";
      content: Array<Record<string, unknown>> | string;
    }>;
  } {
    const systemBlocks: Array<{ type: string; text: string }> = [
      {
        type: "text",
        text: "x-anthropic-billing-header: cc_version=2.1.283.a03; cc_entrypoint=sdk-cli;",
      },
    ];

    const messages: Array<{
      role: "user" | "assistant";
      content: Array<Record<string, unknown>> | string;
    }> = [];

    for (const msg of reqMessages) {
      if (msg.role === "system") {
        if (msg.content) {
          const text =
            typeof msg.content === "string"
              ? msg.content
              : Array.isArray(msg.content)
              ? msg.content.map((c: any) => (typeof c === "string" ? c : c?.text || "")).join("")
              : String(msg.content);
          systemBlocks.push({
            type: "text",
            text,
          });
        }
        continue;
      }

      if (msg.role === "tool") {
        messages.push({
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: msg.tool_call_id || "",
              content: this.convertContent(msg.content),
            },
          ],
        });
        continue;
      }

      if (msg.role === "assistant") {
        const parts: Array<Record<string, unknown>> = [];
        if (msg.content) {
          const text =
            typeof msg.content === "string"
              ? msg.content
              : Array.isArray(msg.content)
              ? msg.content.map((c: any) => (typeof c === "string" ? c : c?.text || "")).join("")
              : String(msg.content);
          if (text) {
            parts.push({
              type: "text",
              text,
            });
          }
        }
        if (msg.tool_calls && msg.tool_calls.length > 0) {
          for (const tc of msg.tool_calls) {
            let parsedArgs = {};
            try {
              parsedArgs = JSON.parse(tc.function.arguments);
            } catch {}
            parts.push({
              type: "tool_use",
              id: tc.id,
              name: tc.function.name,
              input: parsedArgs,
            });
          }
        }
        if (parts.length > 0) {
          messages.push({ role: "assistant", content: parts });
        }
        continue;
      }

      if (msg.role === "user") {
        messages.push({
          role: "user",
          content: this.convertContent(msg.content),
        });
      }
    }

    return { systemBlocks, messages };
  }

  public async handleStream(
    req: ChatCompletionRequest,
    onChunk: (chunk: string) => void,
    signal?: AbortSignal
  ): Promise<void> {
    const creds = ClaudeAuthProvider.getCredentials();
    if (!creds) {
      throw new Error(
        "No active Claude Pro OAuth session found in Keychain. Run `claude auth login` or set CLAUDE_ACCESS_TOKEN."
      );
    }

    const model = this.normalizeModel(req.model);
    const sessionId = req.prompt_cache_key || randomUUID();

    const { systemBlocks, messages } = this.convertMessages(req.messages);

    /* Convert tools to Anthropic tool schema */
    let tools: Array<Record<string, unknown>> | undefined;
    if (req.tools && req.tools.length > 0) {
      tools = req.tools.map((t: ChatTool) => ({
        name: t.function.name,
        description: t.function.description || "",
        input_schema: t.function.parameters || { type: "object", properties: {} },
      }));
    }

    const payload: Record<string, unknown> = {
      model,
      max_tokens: req.max_tokens || 8192,
      stream: true,
      system: systemBlocks,
      messages,
      tools: tools && tools.length > 0 ? tools : undefined,
      /* Automatic prefix caching reuses the stable system/tool/history prefix on loop iterations. */
      cache_control: { type: "ephemeral" },
    };

    if (req.temperature !== undefined) {
      payload.temperature = req.temperature;
    }

    const endpoint = `${config.claude.baseUrl}/v1/messages?beta=true`;
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        Accept: "text/event-stream",
        Authorization: `Bearer ${creds.accessToken}`,
        "Content-Type": "application/json",
        "User-Agent": "claude-cli/2.1.283 (external, sdk-cli)",
        "X-Claude-Code-Session-Id": sessionId,
        "anthropic-beta": "claude-code-20250219,oauth-2025-04-20",
        "anthropic-dangerous-direct-browser-access": "true",
        "anthropic-version": "2023-06-01",
        "x-app": "cli",
      },
      body: JSON.stringify(payload),
      signal,
    });

    if (!response.ok) {
      const errText = await response.text();
      let errMsg = `Claude API error (${response.status}): ${errText}`;
      try {
        const parsed = JSON.parse(errText);
        if (parsed.error?.message) {
          errMsg = `Claude API error (${response.status}): ${parsed.error.message}`;
        }
      } catch {}
      throw new Error(errMsg);
    }

    /* Capture rate limit headers */
    const u5h = response.headers.get("anthropic-ratelimit-unified-5h-utilization");
    const r5h = response.headers.get("anthropic-ratelimit-unified-5h-reset");
    const u7d = response.headers.get("anthropic-ratelimit-unified-7d-utilization");
    const r7d = response.headers.get("anthropic-ratelimit-unified-7d-reset");

    if (u5h !== null || u7d !== null) {
      ClaudeAuthProvider.updateRateLimits(
        u5h ? parseFloat(u5h) : undefined,
        r5h ? parseInt(r5h, 10) : undefined,
        u7d ? parseFloat(u7d) : undefined,
        r7d ? parseInt(r7d, 10) : undefined
      );
    }

    if (!response.body) {
      throw new Error("No response body received from Claude inference API.");
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    const responseId = `chatcmpl-${randomUUID()}`;
    const created = Math.floor(Date.now() / 1000);

    let promptTokens = 0;
    let completionTokens = 0;
    let cacheReadInputTokens = 0;
    let cacheCreationInputTokens = 0;
    let usageReported = false;
    let toolCallCount = 0;
    const blockIndexToToolCallIndex = new Map<number, number>();

    const emitChunk = (delta: Record<string, unknown>, finishReason: string | null = null, usageObj?: Record<string, unknown>) => {
      const chunk = {
        id: responseId,
        object: "chat.completion.chunk",
        created,
        model,
        choices: [
          {
            index: 0,
            delta,
            finish_reason: finishReason,
          },
        ],
        ...(usageObj ? { usage: usageObj } : {}),
      };
      onChunk(`data: ${JSON.stringify(chunk)}\n\n`);
    };

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || !trimmed.startsWith("data: ")) continue;

        const rawData = trimmed.slice(6);
        if (rawData === "[DONE]") {
          continue;
        }

        try {
          const event = JSON.parse(rawData);

          if (event.type === "message_start") {
            if (event.message?.usage) {
              const usage = event.message.usage;
              cacheReadInputTokens = usage.cache_read_input_tokens || 0;
              cacheCreationInputTokens = usage.cache_creation_input_tokens || 0;
              promptTokens = (usage.input_tokens || 0) + cacheReadInputTokens + cacheCreationInputTokens;
              completionTokens = event.message.usage.output_tokens || 0;
              usageReported =
                typeof usage.input_tokens === "number" && typeof usage.output_tokens === "number";
            }
          } else if (event.type === "content_block_start") {
            const blockIndex = typeof event.index === "number" ? event.index : 0;
            if (event.content_block?.type === "tool_use") {
              const tc = event.content_block;
              const toolIdx = toolCallCount++;
              blockIndexToToolCallIndex.set(blockIndex, toolIdx);
              const initialArgs =
                tc.input && typeof tc.input === "object" && Object.keys(tc.input).length > 0
                  ? JSON.stringify(tc.input)
                  : typeof tc.input === "string"
                  ? tc.input
                  : "";
              emitChunk({
                tool_calls: [
                  {
                    index: toolIdx,
                    id: tc.id,
                    type: "function",
                    function: {
                      name: tc.name,
                      arguments: initialArgs,
                    },
                  },
                ],
              });
            }
          } else if (event.type === "content_block_delta") {
            const delta = event.delta;
            if (delta?.type === "text_delta" && delta.text) {
              emitChunk({ content: delta.text });
            } else if (delta?.type === "thinking_delta" && delta.thinking) {
              emitChunk({ reasoning_content: delta.thinking });
            } else if (delta?.type === "input_json_delta" && delta.partial_json) {
              const blockIndex = typeof event.index === "number" ? event.index : 0;
              const toolIdx = blockIndexToToolCallIndex.get(blockIndex) ?? 0;
              emitChunk({
                tool_calls: [
                  {
                    index: toolIdx,
                    function: {
                      arguments: delta.partial_json,
                    },
                  },
                ],
              });
            }
          } else if (event.type === "content_block_stop") {
            /* Block completed */
          } else if (event.type === "message_delta") {
            if (event.usage) {
              completionTokens = (event.usage.output_tokens || completionTokens);
              usageReported = true;
            }
            if (event.delta?.stop_reason) {
              const stopReason =
                event.delta.stop_reason === "tool_use"
                  ? "tool_calls"
                  : event.delta.stop_reason === "end_turn"
                  ? "stop"
                  : event.delta.stop_reason;
              emitChunk({}, stopReason);
            }
          } else if (event.type === "rate_limit_event") {
            const rInfo = event.rate_limit_info?.unifiedWindows;
            if (rInfo) {
              ClaudeAuthProvider.updateRateLimits(
                rInfo.five_hour?.utilization,
                rInfo.five_hour?.resetsAt,
                rInfo.seven_day?.utilization,
                rInfo.seven_day?.resetsAt
              );
            }
          }
        } catch {}
      }
    }

    /* Emit final usage chunk */
    emitChunk(
      {},
      "stop",
      {
        prompt_tokens: promptTokens,
        completion_tokens: completionTokens,
        total_tokens: promptTokens + completionTokens,
        reported: usageReported,
        cached_input_tokens: cacheReadInputTokens,
        cache_creation_input_tokens: cacheCreationInputTokens,
      }
    );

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
    let usage: Record<string, unknown> | undefined;

    await this.handleStream(
      req,
      (chunk: string) => {
        const lines = chunk.split("\n");
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith("data: ") || trimmed === "data: [DONE]") continue;
          try {
            const data = JSON.parse(trimmed.slice(6));
            const choice = data.choices?.[0];
            if (choice?.delta?.content) {
              fullContent += choice.delta.content;
            }
            if (choice?.delta?.tool_calls) {
              for (const tc of choice.delta.tool_calls) {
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
