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
    if (m.startsWith("agy/") || m.startsWith("antigravity/")) return false;
    const colon = m.indexOf(":");
    const base = colon !== -1 ? m.slice(0, colon) : m;
    if (base === "claude-sonnet-4-6" || base === "claude-opus-4-6-thinking" || base === "claude-opus-4-6") return false;
    return (
      base.startsWith("claude/") ||
      base === "claude" ||
      base === "opus" ||
      base === "sonnet" ||
      base === "haiku" ||
      base === "fable" ||
      base.startsWith("opus-") ||
      base.startsWith("sonnet-") ||
      base.startsWith("haiku-") ||
      base.startsWith("fable-") ||
      base.startsWith("claude-")
    );
  }

  private normalizeModel(model: string, explicitEffort?: string): { model: string; effort?: string } {
    let clean = model.trim().toLowerCase();
    if (clean.startsWith("claude/")) clean = clean.slice(7);
    clean = clean.replace(/\s+/g, "-");
    clean = clean.replace(/(\d+)\.(\d+)/g, "$1-$2");

    let resolvedEffort = explicitEffort;
    const colonIndex = clean.lastIndexOf(":");
    if (colonIndex !== -1) {
      const suffix = clean.slice(colonIndex + 1).toLowerCase();
      if (["low", "medium", "high", "xhigh", "max"].includes(suffix)) {
        resolvedEffort = suffix;
        clean = clean.slice(0, colonIndex);
      }
    }

    /* Trailing effort aliases like -high, -medium, -low */
    for (const eff of ["xhigh", "high", "medium", "low", "max"]) {
      if (clean.endsWith(`-${eff}`) && !clean.startsWith("claude-opus-4-6")) {
        resolvedEffort = eff;
        clean = clean.slice(0, -eff.length - 1);
        break;
      }
    }

    if (clean === "claude" || !clean) return { model: config.claude.defaultModel, effort: resolvedEffort };

    /* Aliases */
    if (clean === "sonnet" || clean === "claude-sonnet") return { model: "claude-sonnet-5-5", effort: resolvedEffort };
    if (clean === "opus" || clean === "claude-opus") return { model: "claude-opus-5-5", effort: resolvedEffort };
    if (clean === "haiku" || clean === "claude-haiku") return { model: "claude-haiku-5-5", effort: resolvedEffort };
    if (clean === "fable" || clean === "claude-fable") return { model: "claude-fable-5-2", effort: resolvedEffort };
    if (clean === "opus-5-5") return { model: "claude-opus-5-5", effort: resolvedEffort };
    if (clean === "sonnet-5-5") return { model: "claude-sonnet-5-5", effort: resolvedEffort };
    if (clean === "haiku-5-5") return { model: "claude-haiku-5-5", effort: resolvedEffort };
    if (clean === "sonnet-4-6") return { model: "claude-sonnet-4-6", effort: resolvedEffort };
    if (clean === "opus-4-6") return { model: "claude-opus-4-6", effort: resolvedEffort };

    return { model: clean, effort: resolvedEffort };
  }

  public convertContent(content: unknown): Array<Record<string, unknown>> | string {
    if (typeof content === "string") return content || " ";
    if (!Array.isArray(content)) return content ? String(content) : " ";

    const blocks: Array<Record<string, unknown>> = [];
    for (const item of content as any[]) {
      if (typeof item === "string") {
        if (item.trim()) blocks.push({ type: "text", text: item });
      } else if (item?.type === "text" && typeof item.text === "string") {
        if (item.text.trim()) blocks.push({ type: "text", text: item.text });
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

    return blocks.length > 0 ? blocks : " ";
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

    let lastWasTool = false;

    for (const msg of reqMessages) {
      if (msg.role === "system" || (msg.role as string) === "developer") {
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
        const toolResultBlock = {
          type: "tool_result",
          tool_use_id: msg.tool_call_id || "",
          content: this.convertContent(msg.content),
        };
        const lastMsg = messages[messages.length - 1];
        if (lastWasTool && lastMsg && lastMsg.role === "user" && Array.isArray(lastMsg.content)) {
          lastMsg.content.push(toolResultBlock);
        } else {
          messages.push({
            role: "user",
            content: [toolResultBlock],
          });
        }
        lastWasTool = true;
        continue;
      }

      lastWasTool = false;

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
          const lastMsg = messages[messages.length - 1];
          if (lastMsg && lastMsg.role === "assistant" && Array.isArray(lastMsg.content)) {
            lastMsg.content.push(...parts);
          } else {
            messages.push({ role: "assistant", content: parts });
          }
        }
        continue;
      }

      if (msg.role === "user") {
        const converted = this.convertContent(msg.content);
        const lastMsg = messages[messages.length - 1];
        if (lastMsg && lastMsg.role === "user") {
          if (Array.isArray(lastMsg.content)) {
            if (Array.isArray(converted)) {
              lastMsg.content.push(...converted);
            } else if (typeof converted === "string" && converted) {
              lastMsg.content.push({ type: "text", text: converted });
            }
          } else if (typeof lastMsg.content === "string") {
            const initialText = lastMsg.content;
            lastMsg.content = initialText ? [{ type: "text", text: initialText }] : [];
            if (Array.isArray(converted)) {
              lastMsg.content.push(...converted);
            } else if (typeof converted === "string" && converted) {
              lastMsg.content.push({ type: "text", text: converted });
            }
          }
        } else {
          messages.push({
            role: "user",
            content: converted,
          });
        }
      }
    }

    if (systemBlocks.length > 0) {
      (systemBlocks[systemBlocks.length - 1] as any).cache_control = { type: "ephemeral" };
    }

    const userIndices = messages
      .map((m, idx) => (m.role === "user" ? idx : -1))
      .filter((idx) => idx !== -1);
    if (userIndices.length > 0) {
      const lastUserIdx = userIndices[userIndices.length - 1];
      const targetMsg = messages[lastUserIdx];
      if (Array.isArray(targetMsg.content) && targetMsg.content.length > 0) {
        (targetMsg.content[targetMsg.content.length - 1] as any).cache_control = { type: "ephemeral" };
      } else if (typeof targetMsg.content === "string") {
        targetMsg.content = [
          {
            type: "text",
            text: targetMsg.content,
            cache_control: { type: "ephemeral" },
          },
        ];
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

    const inputEffort = req.reasoning_effort || req.effort || req.thinking?.effort;
    const { model, effort: resolvedEffort } = this.normalizeModel(req.model, inputEffort);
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

      /* Attach ephemeral cache control to the last tool definition for prompt caching */
      (tools[tools.length - 1] as any).cache_control = { type: "ephemeral" };
    }

    const payload: Record<string, unknown> = {
      model,
      max_tokens: req.max_tokens || 8192,
      stream: true,
      system: systemBlocks,
      messages,
      tools: tools && tools.length > 0 ? tools : undefined,
    };

    if (resolvedEffort) {
      payload.output_config = { effort: resolvedEffort };
    }

    if (req.temperature !== undefined) {
      if (!resolvedEffort || req.temperature === 1.0) {
        payload.temperature = req.temperature;
      }
    }

    if (req.top_p !== undefined && !resolvedEffort) {
      payload.top_p = req.top_p;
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

      if (response.status === 429) {
        const r5h = response.headers.get("anthropic-ratelimit-unified-5h-reset");
        const resetNote = r5h ? ` (resets at ${new Date(parseInt(r5h, 10) * 1000).toLocaleTimeString()})` : "";
        errMsg = `Claude Pro rate limit reached${resetNote}. ${errMsg}`;
      }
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
    let thinkingTokens = 0;
    let usageReported = false;
    let toolCallCount = 0;
    let finishReasonEmitted: string | null = null;
    const blockIndexToToolCallIndex = new Map<number, number>();
    const toolCallAccumulatedArgs = new Map<number, string>();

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
              toolCallAccumulatedArgs.set(toolIdx, initialArgs);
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
              thinkingTokens += Math.max(1, Math.ceil(delta.thinking.length / 4));
              emitChunk({ reasoning_content: delta.thinking });
            } else if (delta?.type === "input_json_delta" && delta.partial_json) {
              const blockIndex = typeof event.index === "number" ? event.index : 0;
              const toolIdx = blockIndexToToolCallIndex.get(blockIndex) ?? 0;
              const prevArgs = toolCallAccumulatedArgs.get(toolIdx) || "";
              toolCallAccumulatedArgs.set(toolIdx, prevArgs + delta.partial_json);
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
            const blockIndex = typeof event.index === "number" ? event.index : 0;
            const toolIdx = blockIndexToToolCallIndex.get(blockIndex);
            if (toolIdx !== undefined) {
              const accumulated = toolCallAccumulatedArgs.get(toolIdx) ?? "";
              if (!accumulated || accumulated.trim() === "") {
                emitChunk({
                  tool_calls: [
                    {
                      index: toolIdx,
                      function: {
                        arguments: "{}",
                      },
                    },
                  ],
                });
                toolCallAccumulatedArgs.set(toolIdx, "{}");
              }
            }
          } else if (event.type === "message_delta") {
            if (event.usage) {
              completionTokens = (event.usage.output_tokens || completionTokens);
              if (event.usage.output_tokens_details?.thinking_tokens) {
                thinkingTokens = event.usage.output_tokens_details.thinking_tokens;
              }
              usageReported = true;
            }
            if (event.delta?.stop_reason) {
              const stopReason =
                event.delta.stop_reason === "tool_use"
                  ? "tool_calls"
                  : event.delta.stop_reason === "end_turn"
                  ? "stop"
                  : event.delta.stop_reason;
              finishReasonEmitted = stopReason;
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

    if (!finishReasonEmitted) {
      emitChunk({}, "stop");
    }

    /* Emit final usage chunk with choices: [] per OpenAI spec */
    const finalUsageChunk = {
      id: responseId,
      object: "chat.completion.chunk",
      created,
      model,
      choices: [],
      usage: {
        prompt_tokens: promptTokens,
        completion_tokens: completionTokens,
        total_tokens: promptTokens + completionTokens,
        reported: usageReported,
        prompt_tokens_details: {
          cached_tokens: cacheReadInputTokens,
        },
        completion_tokens_details: {
          reasoning_tokens: thinkingTokens,
        },
        cached_input_tokens: cacheReadInputTokens,
        cache_creation_input_tokens: cacheCreationInputTokens,
        reasoning_tokens: thinkingTokens,
      },
    };
    onChunk(`data: ${JSON.stringify(finalUsageChunk)}\n\n`);

    onChunk("data: [DONE]\n\n");
  }

  public async handleUnary(
    req: ChatCompletionRequest,
    signal?: AbortSignal
  ): Promise<Record<string, unknown>> {
    let fullContent = "";
    let fullReasoning = "";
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
            if (choice?.delta?.reasoning_content) {
              fullReasoning += choice.delta.reasoning_content;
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
            ...(fullReasoning ? { reasoning_content: fullReasoning } : {}),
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
